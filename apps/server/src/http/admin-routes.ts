import type {
  AttentionItem,
  CertificateSummary,
  HorizonTick,
  IssuedTokenResponse,
  OverviewResponse,
  SseEvent,
} from '@graft/contract'
import type { AppContext } from '../context'
import type { TokenType } from '../tokens'
import {
  CreateCertificateRequestSchema,
  CreateDnsProviderRequestSchema,
  CreateHostRequestSchema,
  createId,
  CreateIssuerRequestSchema,
  CreateTokenRequestSchema,
  GRAFT_VERSION,
  HostGrantInputSchema,
  RevokeCertificateRequestSchema,
  TOKEN_PREFIXES,
  UpdateDnsProviderRequestSchema,
  UpdateSettingsRequestSchema,
} from '@graft/contract'
import { Hono } from 'hono'
import { z } from 'zod'
import { sha256Hex } from '../crypto'
import {
  auditRepo,
  certRepo,
  dnsRepo,
  hostDetail,
  hostsRepo,
  issuersRepo,
  renewalRepo,
  settingsRepo,
  tokensRepo,
  usersRepo,
} from '../repo'
import {
  audit,
  buildCertificateDetail,
  createAcmeIssuer,
  createLocalCaIssuer,
  notifyHostSync,
  processDueJobs,
  renewCertificate,
  revokeCertificate,
  runRenewalSweep,
  testDnsProvider,
} from '../services'
import { defaultTokenTtlSeconds, generateToken } from '../tokens'
import { getPrincipal, principalActor, requireAdmin } from './auth'
import { ApiError, badRequest, conflict, notFound } from './errors'
import { parseBody } from './validate'

function issueToken(
  ctx: AppContext,
  input: {
    type: TokenType
    hostId?: string | null
    label?: string | null
    expiresInSeconds?: number | null
    scope?: string | null
  },
): IssuedTokenResponse {
  const plaintext = generateToken(input.type)
  const ttl = input.expiresInSeconds ?? defaultTokenTtlSeconds(input.type)
  const row = tokensRepo.create(ctx.db, {
    id: createId('token'),
    prefix: TOKEN_PREFIXES[input.type],
    type: input.type,
    hostId: input.hostId ?? null,
    label: input.label ?? null,
    scope: input.type === 'api'
      ? (input.scope ?? 'admin')
      : 'host',
    tokenHash: sha256Hex(plaintext),
    expiresAt: ttl !== null
      ? Date.now() + ttl * 1000
      : null,
  })
  return {
    record: tokensRepo.record(ctx.db, row.id)!,
    plaintext,
  }
}

function buildOverview(ctx: AppContext): OverviewResponse {
  const now = Date.now()
  const settings = settingsRepo.get(ctx.db)
  const certs = certRepo.list(ctx.db, {}, settings.renewalFraction)
  const hosts = hostsRepo.list(ctx.db, settings.checkinIntervalSeconds)

  const counts = {
    certificatesTotal: certs.length,
    certificatesValid: certs.filter(c => c.validity === 'valid').length,
    certificatesExpiring: certs.filter(c => c.validity === 'expiring').length,
    certificatesExpired: certs.filter(c => c.validity === 'expired').length,
    certificatesFailing: certs.filter(c => c.operation === 'failed').length,
    certificatesAttention: certs.filter(
      c => c.validity === 'expiring' || c.validity === 'expired' || c.operation === 'failed',
    ).length,
    hostsTotal: hosts.length,
    hostsInSync: hosts.filter(h => h.syncState === 'in_sync').length,
    hostsAttention: hosts.filter(h => h.syncState === 'apply_failed' || h.syncState === 'silent').length,
  }

  const nextRenewalAt = certs
    .map(c => c.renewsAt)
    .filter((v): v is number => v !== null)
    .reduce<number | null>((min, v) => (min === null
      ? v
      : Math.min(min, v)), null)

  const needsAttention: AttentionItem[] = []
  for (const c of certs) {
    if (c.validity === 'expired') {
      needsAttention.push({
        id: createId('auditLog'),
        kind: 'certificate',
        severity: 'critical',
        targetId: c.id,
        targetName: c.name,
        reasonCode: 'expired',
        detail: `Certificate ${c.commonName} has expired`,
        nextActionAt: null,
      })
    }
    else if (c.validity === 'expiring') {
      needsAttention.push({
        id: createId('auditLog'),
        kind: 'certificate',
        severity: 'warning',
        targetId: c.id,
        targetName: c.name,
        reasonCode: 'expiring',
        detail: `Certificate ${c.commonName} expires soon`,
        nextActionAt: c.renewsAt,
      })
    }
    else if (c.operation === 'failed') {
      needsAttention.push({
        id: createId('auditLog'),
        kind: 'certificate',
        severity: 'critical',
        targetId: c.id,
        targetName: c.name,
        reasonCode: 'renewal_failed',
        detail: c.lastError?.message ?? 'Renewal failed',
        nextActionAt: c.lastError?.nextRetryAt ?? null,
      })
    }
  }
  for (const h of hosts) {
    if (h.syncState === 'apply_failed' || h.syncState === 'silent') {
      needsAttention.push({
        id: createId('auditLog'),
        kind: 'host',
        severity: 'warning',
        targetId: h.id,
        targetName: h.name,
        reasonCode: h.syncState,
        detail: `Host ${h.name} is ${h.syncState}`,
        nextActionAt: null,
      })
    }
  }

  const horizon: HorizonTick[] = certs.map(c => ({
    certificateId: c.id,
    commonName: c.commonName,
    notAfter: c.activeVersion?.notAfter ?? 0,
    renewsAt: c.renewsAt,
    validity: c.validity,
    operation: c.operation,
  }))

  return {
    now,
    counts,
    nextRenewalAt,
    needsAttention,
    horizon,
    recentActivity: auditRepo.recent(ctx.db, 20),
    onboarding: {
      hasIssuer: issuersRepo.list(ctx.db).length > 0,
      hasDnsProvider: dnsRepo.list(ctx).length > 0,
      hasCertificate: certs.length > 0,
      hasHost: hosts.length > 0,
    },
  }
}

function sseResponse(ctx: AppContext): Response {
  const encoder = new TextEncoder()
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let unsubscribe: (() => void) | null = null
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      unsubscribe = ctx.sse.subscribe(controller)
      const connected: SseEvent = {
        type: 'connected',
        timestamp: Date.now(),
      }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(connected)}\n\n`))
      pingTimer = setInterval(() => {
        const ping: SseEvent = {
          type: 'ping',
          timestamp: Date.now(),
        }
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(ping)}\n\n`))
        }
        catch {
          /* client gone */
        }
      }, 25_000)
    },
    cancel() {
      if (pingTimer)
        clearInterval(pingTimer)
      if (unsubscribe)
        unsubscribe()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no',
    },
  })
}

const HostIdsBodySchema = z.object({
  hostIds: z.array(z.string()),
})
const GrantsBodySchema = z.object({
  grants: z.array(HostGrantInputSchema),
})
const HostPatchSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  labels: z.array(z.string()).optional(),
})
const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
})
const CreateTokenBodySchema = CreateTokenRequestSchema.extend({
  scope: z.enum(['admin', 'viewer']).optional(),
})

export function adminRoutes(ctx: AppContext): Hono {
  const app = new Hono()
  app.use('*', requireAdmin(ctx))

  // --- Overview & events ----------------------------------------------------

  app.get('/overview', c => c.json(buildOverview(ctx)))

  app.get('/events', () => sseResponse(ctx))

  // --- Issuers --------------------------------------------------------------

  app.get('/issuers', c => c.json({
    issuers: issuersRepo.list(ctx.db),
  }))

  app.post('/issuers', async (c) => {
    const body = await parseBody(c, CreateIssuerRequestSchema)
    const actor = principalActor(getPrincipal(c))
    let issuer
    if (body.kind === 'local_ca') {
      issuer = await createLocalCaIssuer(ctx, {
        name: body.name,
        commonName: body.name,
        validityDays: body.caValidityDays,
      })
    }
    else {
      issuer = await createAcmeIssuer(ctx, {
        name: body.name,
        kind: body.kind,
        directoryUrl: body.directoryUrl,
        email: body.email,
        eabKid: body.eabKid,
        eabHmacKey: body.eabHmacKey,
      })
    }
    audit(ctx, {
      ...actor,
      event: 'issuer.created',
      targetType: 'issuer',
      targetId: issuer.id,
      targetLabel: issuer.name,
    })
    return c.json({ issuer }, 201)
  })

  app.delete('/issuers/:id', (c) => {
    const id = c.req.param('id')
    const issuer = issuersRepo.row(ctx.db, id)
    if (!issuer)
      throw notFound('Issuer not found')
    const dependents = issuersRepo.dependents(ctx.db, id)
    if (dependents.length > 0) {
      throw conflict('IN_USE', 'Issuer is referenced by certificates', {
        dependents,
        dependentCount: dependents.length,
      })
    }
    issuersRepo.delete(ctx.db, id)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'issuer.deleted',
      targetType: 'issuer',
      targetId: id,
      targetLabel: issuer.name,
    })
    ctx.sse.broadcast({
      type: 'issuer.updated',
      entityId: id,
      timestamp: Date.now(),
    })
    return c.json({ ok: true })
  })

  app.get('/issuers/:id/root.pem', (c) => {
    const issuer = issuersRepo.row(ctx.db, c.req.param('id'))
    if (!issuer || issuer.kind !== 'local_ca' || !issuer.ca_cert_pem)
      throw notFound('Root CA not available')
    return c.body(issuer.ca_cert_pem, 200, {
      'content-type': 'application/x-pem-file',
      'content-disposition': `attachment; filename="${issuer.name.replace(/[^\w.-]/g, '_')}-root.pem"`,
    })
  })

  // --- DNS providers --------------------------------------------------------

  app.get('/dns-providers', c => c.json({
    providers: dnsRepo.list(ctx),
  }))

  app.post('/dns-providers', async (c) => {
    const body = await parseBody(c, CreateDnsProviderRequestSchema)
    const provider = dnsRepo.create(ctx, body)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'dns.created',
      targetType: 'dnsProvider',
      targetId: provider.id,
      targetLabel: provider.name,
    })
    ctx.sse.broadcast({
      type: 'dns.updated',
      entityId: provider.id,
      timestamp: Date.now(),
    })
    return c.json({ provider }, 201)
  })

  app.patch('/dns-providers/:id', async (c) => {
    const id = c.req.param('id')
    if (!dnsRepo.row(ctx.db, id))
      throw notFound('DNS provider not found')
    const body = await parseBody(c, UpdateDnsProviderRequestSchema)
    const provider = dnsRepo.update(ctx, id, body)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'dns.updated',
      targetType: 'dnsProvider',
      targetId: id,
      targetLabel: provider.name,
    })
    ctx.sse.broadcast({
      type: 'dns.updated',
      entityId: id,
      timestamp: Date.now(),
    })
    return c.json({ provider })
  })

  app.post('/dns-providers/:id/test', async (c) => {
    const id = c.req.param('id')
    const row = dnsRepo.row(ctx.db, id)
    if (!row)
      throw notFound('DNS provider not found')
    const result = await testDnsProvider(ctx, id)
    dnsRepo.setVerifyResult(ctx.db, id, result.ok)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'dns.test',
      targetType: 'dnsProvider',
      targetId: id,
      targetLabel: row.name,
      result: result.ok ? 'ok' : 'error',
    })
    return c.json(result)
  })

  app.delete('/dns-providers/:id', (c) => {
    const id = c.req.param('id')
    const row = dnsRepo.row(ctx.db, id)
    if (!row)
      throw notFound('DNS provider not found')
    const dependents = dnsRepo.dependents(ctx.db, id)
    if (dependents.length > 0) {
      throw conflict('IN_USE', 'DNS provider is referenced by certificates', {
        dependents,
        dependentCount: dependents.length,
      })
    }
    dnsRepo.delete(ctx.db, id)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'dns.deleted',
      targetType: 'dnsProvider',
      targetId: id,
      targetLabel: row.name,
    })
    ctx.sse.broadcast({
      type: 'dns.updated',
      entityId: id,
      timestamp: Date.now(),
    })
    return c.json({ ok: true })
  })

  // --- Certificates ---------------------------------------------------------

  app.get('/certificates', (c) => {
    const q = c.req.query('q')
    const status = c.req.query('status')
    const issuerId = c.req.query('issuerId')
    const challenge = c.req.query('challenge')
    const settings = settingsRepo.get(ctx.db)
    return c.json({
      certificates: certRepo.list(ctx.db, { q, status, issuerId, challenge }, settings.renewalFraction),
    })
  })

  app.post('/certificates', async (c) => {
    const body = await parseBody(c, CreateCertificateRequestSchema)
    const issuer = issuersRepo.row(ctx.db, body.issuerId)
    if (!issuer)
      throw notFound('Issuer not found')
    if (body.challengeType === 'local' && issuer.kind !== 'local_ca') {
      throw badRequest('Local challenge requires a local_ca issuer')
    }
    if (body.challengeType !== 'local' && issuer.kind === 'local_ca') {
      throw badRequest('ACME challenge requires a non-local issuer')
    }
    if (body.challengeType === 'dns-01') {
      if (!body.dnsProviderId)
        throw badRequest('DNS provider is required for dns-01')
      if (!dnsRepo.row(ctx.db, body.dnsProviderId))
        throw notFound('DNS provider not found')
    }

    const commonName = body.subjectAltNames[0]!
    const id = createId('certificate')
    const cert = certRepo.create(ctx.db, {
      id,
      name: body.name ?? commonName,
      commonName,
      subjectAltNames: body.subjectAltNames,
      issuerId: body.issuerId,
      dnsProviderId: body.dnsProviderId ?? null,
      challengeType: body.challengeType,
      keyType: body.keyType,
      validityDays: body.validityDays,
      autoRenew: body.autoRenew,
    })
    if (body.hostIds.length > 0)
      certRepo.setHosts(ctx.db, id, body.hostIds)

    if (body.issueImmediately) {
      if (body.challengeType === 'local') {
        await renewCertificate(ctx, cert)
      }
      else {
        renewalRepo.upsert(ctx.db, id, Date.now())
        await processDueJobs(ctx)
      }
    }

    if (body.hostIds.length > 0) {
      notifyHostSync(ctx, body.hostIds, id, body.issueImmediately ? 'issued' : 'grants_updated')
    }

    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'cert.created',
      targetType: 'certificate',
      targetId: id,
      targetLabel: cert.name,
    })
    const detail = await buildCertificateDetail(ctx, cert)
    return c.json({ certificate: detail }, 201)
  })

  app.get('/certificates/:id', async (c) => {
    const cert = certRepo.row(ctx.db, c.req.param('id'))
    if (!cert)
      throw notFound('Certificate not found')
    return c.json({ certificate: await buildCertificateDetail(ctx, cert) })
  })

  app.post('/certificates/:id/renew', async (c) => {
    const cert = certRepo.row(ctx.db, c.req.param('id'))
    if (!cert)
      throw notFound('Certificate not found')
    if (certRepo.isRevoked(ctx.db, cert.id))
      throw conflict('CONFLICT', 'Cannot renew a revoked certificate')
    renewalRepo.upsert(ctx.db, cert.id, Date.now())
    await processDueJobs(ctx)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'cert.renew',
      targetType: 'certificate',
      targetId: cert.id,
      targetLabel: cert.name,
    })
    return c.json({ certificate: await buildCertificateDetail(ctx, cert) })
  })

  app.post('/certificates/:id/revoke', async (c) => {
    const cert = certRepo.row(ctx.db, c.req.param('id'))
    if (!cert)
      throw notFound('Certificate not found')
    const body = await parseBody(c, RevokeCertificateRequestSchema)
    if (body.confirmDomain !== cert.common_name) {
      throw badRequest('confirmDomain does not match the certificate common name')
    }
    if (!certRepo.activeVersion(ctx.db, cert.id)) {
      throw conflict(
        'CONFLICT',
        certRepo.isRevoked(ctx.db, cert.id)
          ? 'Certificate is already revoked'
          : 'Certificate has no active version to revoke',
      )
    }
    await revokeCertificate(ctx, cert, body.reason)
    return c.json({ certificate: await buildCertificateDetail(ctx, cert) })
  })

  app.delete('/certificates/:id', (c) => {
    const cert = certRepo.row(ctx.db, c.req.param('id'))
    if (!cert)
      throw notFound('Certificate not found')
    certRepo.softDelete(ctx.db, cert.id)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'cert.deleted',
      targetType: 'certificate',
      targetId: cert.id,
      targetLabel: cert.name,
    })
    ctx.sse.broadcast({
      type: 'certificate.updated',
      entityId: cert.id,
      timestamp: Date.now(),
    })
    return c.json({ ok: true })
  })

  app.put('/certificates/:id/hosts', async (c) => {
    const cert = certRepo.row(ctx.db, c.req.param('id'))
    if (!cert)
      throw notFound('Certificate not found')
    const body = await parseBody(c, HostIdsBodySchema)
    const previous = certRepo.grantedHostIds(ctx.db, cert.id)
    certRepo.setHosts(ctx.db, cert.id, body.hostIds)
    notifyHostSync(ctx, [
      ...previous,
      ...body.hostIds,
    ], cert.id, 'hosts_updated')
    return c.json({ certificate: await buildCertificateDetail(ctx, cert) })
  })

  app.get('/certificates/:id/fullchain.pem', (c) => {
    const active = certRepo.activeVersion(ctx.db, c.req.param('id'))
    if (!active)
      throw notFound('No active version')
    return c.body(active.fullchain_pem, 200, { 'content-type': 'application/x-pem-file' })
  })

  // --- Hosts ----------------------------------------------------------------

  app.get('/hosts', (c) => {
    const settings = settingsRepo.get(ctx.db)
    return c.json({
      hosts: hostsRepo.list(ctx.db, settings.checkinIntervalSeconds),
    })
  })

  app.post('/hosts', async (c) => {
    const body = await parseBody(c, CreateHostRequestSchema)
    const host = hostsRepo.create(ctx.db, {
      id: createId('host'),
      name: body.name,
      labels: body.labels,
    })
    if (body.grants.length > 0)
      hostsRepo.setGrants(ctx.db, host.id, body.grants)

    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'host.created',
      targetType: 'host',
      targetId: host.id,
      targetLabel: host.name,
    })

    let enrollmentToken: IssuedTokenResponse | undefined
    if (body.issueEnrollmentToken) {
      enrollmentToken = issueToken(ctx, { type: 'enrollment', hostId: host.id, label: 'enrollment' })
    }
    ctx.sse.broadcast({
      type: 'host.updated',
      entityId: host.id,
      timestamp: Date.now(),
    })
    const response: Record<string, unknown> = {
      host: hostDetail(ctx.db, host.id),
    }
    if (enrollmentToken)
      response.enrollmentToken = enrollmentToken
    return c.json(response, 201)
  })

  app.get('/hosts/:id', (c) => {
    const host = hostDetail(ctx.db, c.req.param('id'))
    if (!host)
      throw notFound('Host not found')
    return c.json({ host })
  })

  app.patch('/hosts/:id', async (c) => {
    const id = c.req.param('id')
    if (!hostsRepo.row(ctx.db, id))
      throw notFound('Host not found')
    const body = await parseBody(c, HostPatchSchema)
    hostsRepo.update(ctx.db, id, body)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'host.updated',
      targetType: 'host',
      targetId: id,
    })
    ctx.sse.broadcast({
      type: 'host.updated',
      entityId: id,
      timestamp: Date.now(),
    })
    return c.json({
      host: hostDetail(ctx.db, id),
    })
  })

  app.delete('/hosts/:id', (c) => {
    const id = c.req.param('id')
    const row = hostsRepo.row(ctx.db, id)
    if (!row)
      throw notFound('Host not found')
    hostsRepo.delete(ctx.db, id)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'host.deleted',
      targetType: 'host',
      targetId: id,
      targetLabel: row.name,
    })
    ctx.sse.broadcast({
      type: 'host.updated',
      entityId: id,
      timestamp: Date.now(),
    })
    return c.json({ ok: true })
  })

  app.put('/hosts/:id/grants', async (c) => {
    const id = c.req.param('id')
    if (!hostsRepo.row(ctx.db, id))
      throw notFound('Host not found')
    const body = await parseBody(c, GrantsBodySchema)
    hostsRepo.setGrants(ctx.db, id, body.grants)
    notifyHostSync(ctx, [id], null, 'grants_updated')
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'host.grants',
      targetType: 'host',
      targetId: id,
    })
    ctx.sse.broadcast({
      type: 'host.updated',
      entityId: id,
      timestamp: Date.now(),
    })
    return c.json({
      host: hostDetail(ctx.db, id),
    })
  })

  // --- Tokens ---------------------------------------------------------------

  app.get('/tokens', (c) => {
    const hostId = c.req.query('hostId')
    const type = c.req.query('type')
    return c.json({
      tokens: tokensRepo.list(ctx.db, { hostId, type }),
    })
  })

  app.post('/tokens', async (c) => {
    const body = await parseBody(c, CreateTokenBodySchema)
    if ((body.type === 'host' || body.type === 'enrollment') && !body.hostId) {
      throw badRequest('hostId is required for host/enrollment tokens')
    }
    if (body.hostId && !hostsRepo.row(ctx.db, body.hostId))
      throw notFound('Host not found')
    const issued = issueToken(ctx, body)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'token.created',
      targetType: 'token',
      targetId: issued.record.id,
      targetLabel: issued.record.label,
      payload: { type: body.type },
    })
    return c.json(issued, 201)
  })

  app.post('/tokens/:id/revoke', (c) => {
    const id = c.req.param('id')
    const record = tokensRepo.record(ctx.db, id)
    if (!record)
      throw notFound('Token not found')
    tokensRepo.revoke(ctx.db, id)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'token.revoked',
      targetType: 'token',
      targetId: id,
    })
    return c.json({
      record: tokensRepo.record(ctx.db, id),
    })
  })

  app.post('/tokens/:id/rotate', (c) => {
    const id = c.req.param('id')
    const row = tokensRepo.rowById(ctx.db, id)
    if (!row || row.type !== 'host' || !row.host_id)
      throw badRequest('Only host tokens can be rotated')
    tokensRepo.revoke(ctx.db, id)
    const issued = issueToken(ctx, { type: 'host', hostId: row.host_id, label: row.label })
    const actor = principalActor(getPrincipal(c))
    audit(ctx, {
      ...actor,
      event: 'token.rotated',
      targetType: 'token',
      targetId: id,
    })
    return c.json(issued, 201)
  })

  // --- Audit ----------------------------------------------------------------

  app.get('/audit', (c) => {
    const actor = c.req.query('actor')
    const event = c.req.query('event')
    const target = c.req.query('target')
    const result = c.req.query('result')
    const limitRaw = c.req.query('limit')
    const limit = limitRaw
      ? Number(limitRaw)
      : undefined
    const cursor = c.req.query('cursor')
    return c.json(auditRepo.list(ctx.db, {
      actor,
      event,
      target,
      result,
      limit,
      cursor,
    }))
  })

  app.get('/audit/export', (c) => {
    const actor = c.req.query('actor')
    const event = c.req.query('event')
    const target = c.req.query('target')
    const result = c.req.query('result')
    const items = auditRepo.allForExport(ctx.db, { actor, event, target, result })
    const body = items.map(i => JSON.stringify(i)).join('\n')
    return c.body(body, 200, { 'content-type': 'application/x-ndjson' })
  })

  // --- Settings & access ----------------------------------------------------

  app.get('/settings', (c) => {
    const settings = settingsRepo.get(ctx.db)
    return c.json({
      settings,
      system: {
        version: GRAFT_VERSION,
        masterKeySource: ctx.config.masterKeySource,
        dbPath: ctx.config.dbPath,
        uptimeSeconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
      },
    })
  })

  app.patch('/settings', async (c) => {
    const body = await parseBody(c, UpdateSettingsRequestSchema)
    const settings = settingsRepo.update(ctx.db, body)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, { ...actor, event: 'settings.updated' })
    return c.json({ settings })
  })

  app.post('/settings/test-webhook', async (c) => {
    const settings = settingsRepo.get(ctx.db)
    if (!settings.webhookUrl)
      throw badRequest('No webhook URL configured')
    try {
      const res = await fetch(settings.webhookUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event: 'test',
          timestamp: Date.now(),
          payload: {},
        }),
      })
      return c.json({ ok: res.ok, status: res.status })
    }
    catch (e) {
      return c.json({
        ok: false,
        error: e instanceof Error
          ? e.message
          : String(e),
      })
    }
  })

  app.post('/settings/password', async (c) => {
    const principal = getPrincipal(c)
    if (principal?.kind !== 'user')
      throw badRequest('Password change requires a session')
    const body = await parseBody(c, ChangePasswordSchema)
    const row = usersRepo.findById(ctx.db, principal.user.id)
    if (!row)
      throw notFound('User not found')
    const ok = await Bun.password.verify(body.currentPassword, row.password_hash)
    if (!ok)
      throw new ApiError(400, 'INVALID_CREDENTIALS', 'Current password is incorrect')
    const passwordHash = await Bun.password.hash(body.newPassword, { algorithm: 'argon2id' })
    if (usersRepo.findById(ctx.db, row.id)?.password_hash !== row.password_hash)
      throw conflict('PASSWORD_CHANGED', 'Password changed during this request')
    usersRepo.updatePassword(ctx.db, row.id, passwordHash, principal.sessionId)
    audit(ctx, {
      actorType: 'user',
      actorId: row.id,
      actorName: row.username,
      event: 'auth.password_changed',
    })
    return c.json({ ok: true })
  })

  app.post('/renewal/run', async (c) => {
    const result = await runRenewalSweep(ctx)
    const actor = principalActor(getPrincipal(c))
    audit(ctx, { ...actor, event: 'renewal.run', payload: result })
    return c.json(result)
  })

  return app
}

export type { CertificateSummary }
