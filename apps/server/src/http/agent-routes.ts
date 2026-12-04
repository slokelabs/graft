import type { AgentCertManifestEntry, AgentConfigResponse, AgentStatusReport } from '@graft/contract'
import type { Context } from 'hono'
import type { AppContext } from '../context'
import type { HostRow, TokenRow } from '../repo'
import {
  AgentEnrollRequestSchema,
  AgentStatusReportSchema,
  createId,
  TOKEN_PREFIXES,
} from '@graft/contract'
import { Hono } from 'hono'
import { decryptSecret, fileChecksum, sha256Hex } from '../crypto'
import {
  certRepo,
  hostsRepo,
  manifestEntry,
  pullEventsRepo,
  settingsRepo,
  tokensRepo,
} from '../repo'
import {
  audit,
  noteHostCheckin,
  sendWebhook,
} from '../services'
import { generateToken } from '../tokens'
import { readBearerToken } from './auth'
import { forbidden, notFound, unauthorized } from './errors'
import { parseBody } from './validate'

interface HostAuth {
  token: TokenRow
  host: HostRow
}

const MAX_HOOK_OUTPUT_LENGTH = 256 * 1024
const HOOK_OUTPUT_TRUNCATED = '\n\n[hook output truncated]'

function formatHookEntry(hook: AgentStatusReport['hooks'][number]): string {
  const command = hook.exitCode === 0
    ? `$ ${hook.command}`
    : `$ ${hook.command} [exit ${hook.exitCode}]`
  return [
    command,
    hook.stdout.trim(),
    hook.stderr.trim(),
  ].filter(Boolean).join('\n')
}

function resolveHost(ctx: AppContext, c: Context): HostAuth | null {
  const bearer = readBearerToken(c)
  if (!bearer)
    return null
  const token = tokensRepo.findByHash(ctx.db, sha256Hex(bearer))
  if (!token || token.revoked_at !== null)
    return null
  if (token.expires_at !== null && token.expires_at <= Date.now())
    return null
  if (token.type !== 'host' || !token.host_id)
    return null
  const host = hostsRepo.row(ctx.db, token.host_id)
  if (!host)
    return null
  return { token, host }
}

function manifestForHost(ctx: AppContext, hostId: string): AgentCertManifestEntry[] {
  return hostsRepo.grantsForHost(ctx.db, hostId).map((g) => {
    const grant = hostsRepo.grant(ctx.db, hostId, g.certificateId)
    return manifestEntry(ctx.db, grant!)
  })
}

function configResponse(ctx: AppContext, host: HostRow): AgentConfigResponse {
  return {
    host: { id: host.id, name: host.name },
    checkinIntervalSeconds: settingsRepo.get(ctx.db).checkinIntervalSeconds,
    certificates: manifestForHost(ctx, host.id),
  }
}

export function agentRoutes(ctx: AppContext): Hono {
  const app = new Hono()

  app.post('/enroll', async (c) => {
    const bearer = readBearerToken(c)
    if (!bearer || !bearer.startsWith(TOKEN_PREFIXES.enrollment))
      throw unauthorized()
    const token = tokensRepo.findByHash(ctx.db, sha256Hex(bearer))
    const now = Date.now()
    if (
      !token
      || token.type !== 'enrollment'
      || token.revoked_at !== null
      || token.spent_at !== null
      || (token.expires_at !== null && token.expires_at <= now)
    ) {
      throw unauthorized('Invalid or expired enrollment token')
    }
    if (!token.host_id)
      throw unauthorized('Enrollment token has no host')

    // Atomically mark spent; replay (already spent) is rejected here.
    const spend = ctx.db
      .query<{ id: string }, [number, string, number]>(
        'UPDATE tokens SET spent_at = ? WHERE id = ? AND type = \'enrollment\' AND spent_at IS NULL AND (expires_at IS NULL OR expires_at > ?) RETURNING id',
      )
      .get(now, token.id, now)
    if (!spend)
      throw unauthorized('Enrollment token already used')

    const host = hostsRepo.row(ctx.db, token.host_id)!
    const body = await parseBody(c, AgentEnrollRequestSchema)

    hostsRepo.updateMeta(ctx.db, host.id, {
      platform: body.platform,
      arch: body.arch,
      agentVersion: body.agentVersion,
      ip: c.req.header('x-forwarded-for') ?? null,
      lastSeenAt: now,
    })
    noteHostCheckin(ctx, host.id)

    // Create the persistent host token.
    const hostToken = generateToken('host')
    const tokenId = createId('token')
    tokensRepo.create(ctx.db, {
      id: tokenId,
      prefix: TOKEN_PREFIXES.host,
      type: 'host',
      hostId: host.id,
      label: 'agent',
      scope: 'host',
      tokenHash: sha256Hex(hostToken),
      expiresAt: null,
    })

    pullEventsRepo.insert(ctx.db, {
      id: createId('pullEvent'),
      hostId: host.id,
      certificateId: null,
      versionId: null,
      eventType: 'enroll',
      httpStatus: 200,
      fingerprint: null,
      message: null,
    })
    audit(ctx, {
      actorType: 'host',
      actorId: host.id,
      actorName: host.name,
      event: 'host.enrolled',
      targetType: 'host',
      targetId: host.id,
      targetLabel: host.name,
      sourceIp: c.req.header('x-forwarded-for') ?? null,
    })
    ctx.sse.broadcast({
      type: 'host.updated',
      entityId: host.id,
      timestamp: Date.now(),
    })

    return c.json({
      ...configResponse(ctx, host),
      hostToken,
    }, 201)
  })

  app.get('/config', (c) => {
    const auth = resolveHost(ctx, c)
    if (!auth)
      throw unauthorized()
    hostsRepo.updateMeta(ctx.db, auth.host.id, {
      ip: c.req.header('x-forwarded-for') ?? null,
      lastSeenAt: Date.now(),
    })
    noteHostCheckin(ctx, auth.host.id)
    return c.json(configResponse(ctx, auth.host))
  })

  app.get('/events', (c) => {
    const auth = resolveHost(ctx, c)
    if (!auth)
      throw unauthorized()
    const hostId = auth.host.id

    hostsRepo.updateMeta(ctx.db, hostId, {
      ip: c.req.header('x-forwarded-for') ?? null,
      lastSeenAt: Date.now(),
    })
    noteHostCheckin(ctx, hostId)

    const encoder = new TextEncoder()
    let pingTimer: ReturnType<typeof setInterval> | null = null
    let unsubscribe: (() => void) | null = null
    let closed = false

    const cleanup = () => {
      if (closed)
        return
      closed = true
      if (pingTimer)
        clearInterval(pingTimer)
      pingTimer = null
      if (unsubscribe)
        unsubscribe()
      unsubscribe = null
    }

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        unsubscribe = ctx.agentSse.subscribe(hostId, controller)
        const connected = {
          type: 'connected' as const,
          hostId,
          timestamp: Date.now(),
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(connected)}\n\n`))
        pingTimer = setInterval(() => {
          const ping = {
            type: 'ping' as const,
            timestamp: Date.now(),
          }
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(ping)}\n\n`))
          }
          catch {
            cleanup()
          }
        }, 25_000)
      },
      cancel() {
        cleanup()
      },
    })

    c.req.raw.signal.addEventListener('abort', cleanup)

    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
        'x-accel-buffering': 'no',
      },
    })
  })

  app.get('/certificates', (c) => {
    const auth = resolveHost(ctx, c)
    if (!auth)
      throw unauthorized()
    return c.json({
      certificates: manifestForHost(ctx, auth.host.id),
    })
  })

  app.get('/certificates/:certId/bundle', (c) => {
    const auth = resolveHost(ctx, c)
    if (!auth)
      throw unauthorized()
    const certId = c.req.param('certId')
    const grant = hostsRepo.grant(ctx.db, auth.host.id, certId)
    if (!grant)
      throw forbidden('Host is not granted this certificate')

    const version = grant.pinned_version_id
      ? certRepo.versionById(ctx.db, grant.pinned_version_id)
      : certRepo.activeVersion(ctx.db, certId)
    if (!version)
      throw notFound('No issued version for this certificate')

    const cert = certRepo.row(ctx.db, certId)
    const fingerprint = version.fingerprint_sha256
    const etag = `"${fingerprint}"`

    const inm = c.req.header('if-none-match')
    const inmFp = inm?.replace(/^"?/, '').replace(/"?$/, '') ?? null
    if (inmFp && inmFp === fingerprint) {
      pullEventsRepo.insert(ctx.db, {
        id: createId('pullEvent'),
        hostId: auth.host.id,
        certificateId: certId,
        versionId: version.id,
        eventType: 'not_modified',
        httpStatus: 304,
        fingerprint,
        message: null,
      })
      c.header('ETag', etag)
      return c.body(null, 304)
    }

    const privateKeyPem = decryptSecret(ctx.config.masterKey, version.private_key_enc)
    const files = {
      certificate: version.cert_pem,
      chain: version.chain_pem,
      fullchain: version.fullchain_pem,
      privateKey: privateKeyPem,
    }
    hostsRepo.markPulled(ctx.db, grant.id, fingerprint)
    pullEventsRepo.insert(ctx.db, {
      id: createId('pullEvent'),
      hostId: auth.host.id,
      certificateId: certId,
      versionId: version.id,
      eventType: 'pull',
      httpStatus: 200,
      fingerprint,
      message: null,
    })
    audit(ctx, {
      actorType: 'host',
      actorId: auth.host.id,
      actorName: auth.host.name,
      event: 'cert.pulled',
      targetType: 'certificate',
      targetId: certId,
      targetLabel: cert?.name ?? null,
      payload: { fingerprint },
    })
    ctx.sse.broadcast({
      type: 'host.updated',
      entityId: auth.host.id,
      timestamp: Date.now(),
    })

    c.header('ETag', etag)
    return c.json({
      certificateId: certId,
      versionId: version.id,
      versionNumber: version.version_number,
      commonName: cert?.common_name ?? '',
      subjectAltNames: cert
        ? (JSON.parse(cert.subject_alt_names) as string[])
        : [],
      serial: version.serial,
      fingerprint,
      notBefore: version.not_before,
      notAfter: version.not_after,
      files,
      checksums: {
        certificate: fileChecksum(files.certificate),
        chain: fileChecksum(files.chain),
        fullchain: fileChecksum(files.fullchain),
        privateKey: fileChecksum(files.privateKey),
      },
    })
  })

  app.post('/status', async (c) => {
    const auth = resolveHost(ctx, c)
    if (!auth)
      throw unauthorized()
    const body = await parseBody(c, AgentStatusReportSchema)
    const now = Date.now()

    hostsRepo.updateMeta(ctx.db, auth.host.id, {
      platform: body.platform,
      arch: body.arch,
      agentVersion: body.agentVersion,
      ip: c.req.header('x-forwarded-for') ?? null,
      lastSeenAt: now,
    })
    noteHostCheckin(ctx, auth.host.id)

    const deployErrorCertIds = new Set(body.certificates
      .filter(item => item.status === 'deploy_error')
      .map(item => item.certificateId))
    const failures: Array<{ certificateId: string, error: string | null, exitCode?: number }> = []
    for (const item of body.certificates) {
      // The bundle GET already records the HTTP 304 event.
      if (item.status === 'not_modified')
        continue
      const grant = hostsRepo.grant(ctx.db, auth.host.id, item.certificateId)
      if (!grant)
        continue
      const version = grant.pinned_version_id
        ? certRepo.versionById(ctx.db, grant.pinned_version_id)
        : certRepo.activeVersion(ctx.db, item.certificateId)
      if (item.status === 'deployed') {
        const preserveError = Number(deployErrorCertIds.has(item.certificateId))
        ctx.db.run(
          `UPDATE host_grants SET applied_fingerprint = ?, last_applied_at = ?,
           last_hook_exit_code = CASE WHEN ? THEN last_hook_exit_code ELSE NULL END,
           last_hook_output = CASE WHEN ? THEN last_hook_output ELSE NULL END WHERE id = ?`,
          [
            item.fingerprint || grant.applied_fingerprint,
            now,
            preserveError,
            preserveError,
            grant.id,
          ],
        )
        pullEventsRepo.insert(ctx.db, {
          id: createId('pullEvent'),
          hostId: auth.host.id,
          certificateId: item.certificateId,
          versionId: item.versionId ?? version?.id ?? null,
          eventType: 'deploy_ok',
          httpStatus: null,
          fingerprint: item.fingerprint ?? null,
          message: null,
        })
      }
      else if (item.status === 'deploy_error') {
        ctx.db.run(
          'UPDATE host_grants SET last_hook_exit_code = 1, last_hook_output = ? WHERE id = ?',
          [item.error ?? 'deploy error', grant.id],
        )
        pullEventsRepo.insert(ctx.db, {
          id: createId('pullEvent'),
          hostId: auth.host.id,
          certificateId: item.certificateId,
          versionId: item.versionId ?? version?.id ?? null,
          eventType: 'deploy_error',
          httpStatus: null,
          fingerprint: item.fingerprint ?? null,
          message: item.error ?? null,
        })
        failures.push({
          certificateId: item.certificateId,
          error: item.error ?? null,
        })
      }
      else if (item.status === 'pulled') {
        pullEventsRepo.insert(ctx.db, {
          id: createId('pullEvent'),
          hostId: auth.host.id,
          certificateId: item.certificateId,
          versionId: item.versionId ?? version?.id ?? null,
          eventType: 'pull',
          httpStatus: null,
          fingerprint: item.fingerprint ?? null,
          message: null,
        })
      }
    }

    const hookResults = new Map<string, { certificateId: string, exitCode: number, output: string, truncated: boolean }>()
    for (const hook of body.hooks) {
      const grant = hostsRepo.grant(ctx.db, auth.host.id, hook.certificateId)
      if (!grant)
        continue
      const entry = formatHookEntry(hook)
      const result = hookResults.get(grant.id) ?? {
        certificateId: hook.certificateId,
        exitCode: 0,
        output: '',
        truncated: false,
      }
      result.exitCode = hook.exitCode || result.exitCode
      if (!result.truncated) {
        const output = result.output
          ? `${result.output}\n\n${entry}`
          : entry
        result.truncated = output.length > MAX_HOOK_OUTPUT_LENGTH
        result.output = result.truncated
          ? output.slice(0, MAX_HOOK_OUTPUT_LENGTH - HOOK_OUTPUT_TRUNCATED.length).trimEnd() + HOOK_OUTPUT_TRUNCATED
          : output
      }
      hookResults.set(grant.id, result)
      pullEventsRepo.insert(ctx.db, {
        id: createId('pullEvent'),
        hostId: auth.host.id,
        certificateId: hook.certificateId,
        versionId: null,
        eventType: hook.exitCode === 0
          ? 'hook_ok'
          : 'hook_error',
        httpStatus: null,
        fingerprint: null,
        message: entry,
      })
      if (hook.exitCode !== 0) {
        failures.push({
          certificateId: hook.certificateId,
          exitCode: hook.exitCode,
          error: hook.stderr || hook.stdout || null,
        })
      }
    }
    for (const [grantId, result] of hookResults) {
      if (result.exitCode === 0 && deployErrorCertIds.has(result.certificateId))
        continue
      ctx.db.run('UPDATE host_grants SET last_hook_exit_code = ?, last_hook_output = ? WHERE id = ?', [
        result.exitCode,
        result.output,
        grantId,
      ])
    }

    ctx.sse.broadcast({ type: 'host.updated', entityId: auth.host.id, timestamp: now })
    for (const failure of failures) {
      await sendWebhook(ctx, 'host.apply_failed', {
        hostId: auth.host.id,
        hostName: auth.host.name,
        ...failure,
      })
    }
    return c.json({ ok: true })
  })

  return app
}
