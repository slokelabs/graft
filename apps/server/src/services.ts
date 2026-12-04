import type { IssuedCertificate } from '@graft/acme'
import type {
  IssuerEnvironment,
  IssuerKind,
  SseEvent,
} from '@graft/contract'
import type { AgentSseHub, AppContext, SseHub } from './context'
import type { AuditInput, CertificateRow, IssuerRow } from './repo'
import {
  createDnsProvider,
  createHttp01Store,
  generateLocalCa,
  getAcmeDirectoryUrl,
  issueWithAcme,
  issueWithLocalCa,
  parseCertChain,
  registerAcmeAccount,
  revokeWithAcme,
} from '@graft/acme'
import { createId } from '@graft/contract'
import { decryptSecret, encryptSecret } from './crypto'
import {
  auditRepo,
  certRepo,
  dnsRepo,
  hostsRepo,
  issuersRepo,
  renewalRepo,
  settingsRepo,
} from './repo'

const REASON_CODES: Record<string, number> = {
  unspecified: 0,
  key_compromise: 1,
  superseded: 4,
  cessation_of_operation: 5,
}

export function issuerEnvironment(kind: IssuerKind): IssuerEnvironment {
  switch (kind) {
    case 'local_ca':
      return 'local'
    case 'letsencrypt_staging':
      return 'staging'
    default:
      return 'production'
  }
}

// ---------------------------------------------------------------------------
// SSE hub
// ---------------------------------------------------------------------------

export function createSseHub(): SseHub {
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  return {
    broadcast(event: SseEvent) {
      const data = new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
      for (const controller of clients) {
        try {
          controller.enqueue(data)
        }
        catch {
          clients.delete(controller)
        }
      }
    },
    subscribe(controller) {
      clients.add(controller)
      return () => {
        clients.delete(controller)
      }
    },
  }
}

export function createAgentSseHub(): AgentSseHub {
  const clients = new Map<string, Set<ReadableStreamDefaultController<Uint8Array>>>()
  return {
    subscribe(hostId, controller) {
      let set = clients.get(hostId)
      if (!set) {
        set = new Set()
        clients.set(hostId, set)
      }
      set.add(controller)
      return () => {
        const current = clients.get(hostId)
        if (!current)
          return
        current.delete(controller)
        if (current.size === 0)
          clients.delete(hostId)
      }
    },
    send(hostId, event) {
      const set = clients.get(hostId)
      if (!set || set.size === 0)
        return
      const data = new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
      for (const controller of set) {
        try {
          controller.enqueue(data)
        }
        catch {
          set.delete(controller)
        }
      }
      if (set.size === 0)
        clients.delete(hostId)
    },
  }
}

/**
 * Push a sync event to every connected agent for the given hosts. Used when a
 * certificate or its grants change so agents can pull the new manifest.
 */
export function notifyHostSync(
  ctx: AppContext,
  hostIds: Iterable<string>,
  certificateId: string | null,
  reason: string,
): void {
  const timestamp = Date.now()
  const seen = new Set<string>()
  for (const hostId of hostIds) {
    if (seen.has(hostId))
      continue
    seen.add(hostId)
    ctx.agentSse.send(hostId, {
      type: 'sync',
      certificateId,
      reason,
      timestamp,
    })
  }
}

/** Push a sync event to all hosts currently granted the given certificate. */
export function notifyCertificateSync(ctx: AppContext, certificateId: string, reason: string): void {
  notifyHostSync(ctx, certRepo.grantedHostIds(ctx.db, certificateId), certificateId, reason)
}

// ---------------------------------------------------------------------------
// Audit helper (insert + broadcast)
// ---------------------------------------------------------------------------

export function audit(ctx: AppContext, input: AuditInput) {
  const log = auditRepo.insert(ctx.db, input)
  ctx.sse.broadcast({ type: 'audit.created', entityId: log.targetId ?? undefined, timestamp: log.createdAt })
  return log
}

// ---------------------------------------------------------------------------
// Issuance
// ---------------------------------------------------------------------------

function buildDnsProvider(ctx: AppContext, dnsProviderId: string | null) {
  if (!dnsProviderId)
    return undefined
  const row = dnsRepo.row(ctx.db, dnsProviderId)
  if (!row)
    throw new Error('DNS provider not found')
  const credentials = JSON.parse(decryptSecret(ctx.config.masterKey, row.credentials_enc)) as Record<
    string,
    string
  >
  return createDnsProvider(row.type as Parameters<typeof createDnsProvider>[0], credentials)
}

/** Run a connectivity/credential test for a DNS provider. */
export async function testDnsProvider(
  ctx: AppContext,
  dnsProviderId: string,
): Promise<{ ok: boolean, steps: Array<{ name: string, ok: boolean, detail: string }> }> {
  const row = dnsRepo.row(ctx.db, dnsProviderId)
  if (!row)
    throw new Error('DNS provider not found')
  const credentials = JSON.parse(decryptSecret(ctx.config.masterKey, row.credentials_enc)) as Record<
    string,
    string
  >
  const adapter = createDnsProvider(row.type as Parameters<typeof createDnsProvider>[0], credentials)
  return adapter.test(JSON.parse(row.zones || '[]') as string[])
}

async function issueWithIssuer(ctx: AppContext, cert: CertificateRow, issuer: IssuerRow): Promise<IssuedCertificate> {
  const subjectAltNames = JSON.parse(cert.subject_alt_names) as string[]

  if (issuer.kind === 'local_ca') {
    if (!issuer.ca_cert_pem || !issuer.ca_private_key_enc) {
      throw new Error('Local CA issuer is missing its CA material')
    }
    const caKeyPem = decryptSecret(ctx.config.masterKey, issuer.ca_private_key_enc)
    return issueWithLocalCa({
      caCertPem: issuer.ca_cert_pem,
      caPrivateKeyPem: caKeyPem,
      commonName: cert.common_name,
      subjectAltNames,
      keyType: cert.key_type as Parameters<typeof issueWithLocalCa>[0]['keyType'],
      validityDays: cert.validity_days,
    })
  }

  const directoryUrl = getAcmeDirectoryUrl(issuer.kind as IssuerKind, issuer.directory_url)
  if (!directoryUrl)
    throw new Error('No ACME directory URL resolved for issuer')
  if (!issuer.account_private_key_enc)
    throw new Error('ACME issuer is missing its account key')

  const accountKeyPem = decryptSecret(ctx.config.masterKey, issuer.account_private_key_enc)
  const eabHmacKey = issuer.eab_hmac_enc
    ? decryptSecret(ctx.config.masterKey, issuer.eab_hmac_enc)
    : null
  const challengeType = cert.challenge_type as 'dns-01' | 'http-01'

  const dnsProvider = challengeType === 'dns-01'
    ? buildDnsProvider(ctx, cert.dns_provider_id)
    : undefined

  return issueWithAcme({
    directoryUrl,
    accountUrl: issuer.account_url,
    accountKeyPem,
    email: issuer.email,
    eabKid: issuer.eab_kid,
    eabHmacKey,
    commonName: cert.common_name,
    subjectAltNames,
    keyType: cert.key_type as Parameters<typeof issueWithAcme>[0]['keyType'],
    challengeType,
    dnsProvider,
    http01Store: ctx.http01Store,
  })
}

function persistIssuedVersion(ctx: AppContext, cert: CertificateRow, issued: IssuedCertificate) {
  const versionNumber = certRepo.nextVersionNumber(ctx.db, cert.id)
  const versionId = createId('version')
  return certRepo.createVersion(ctx.db, {
    id: versionId,
    certificateId: cert.id,
    versionNumber,
    serial: issued.serial,
    issuerCn: issued.issuerCn,
    keyType: cert.key_type,
    notBefore: issued.notBefore,
    notAfter: issued.notAfter,
    fingerprintSha256: issued.fingerprintSha256,
    certPem: issued.certPem,
    chainPem: issued.chainPem,
    fullchainPem: issued.fullchainPem,
    privateKeyEnc: encryptSecret(ctx.config.masterKey, issued.privateKeyPem),
  })
}

/** Issue a new version for a certificate synchronously. Throws on failure. */
export async function renewCertificate(ctx: AppContext, cert: CertificateRow): Promise<void> {
  const issuer = issuersRepo.row(ctx.db, cert.issuer_id)
  if (!issuer)
    throw new Error('Issuer not found')
  const issued = await issueWithIssuer(ctx, cert, issuer)
  const version = persistIssuedVersion(ctx, cert, issued)
  audit(ctx, {
    actorType: 'system',
    actorName: 'system',
    event: 'cert.renewed',
    targetType: 'certificate',
    targetId: cert.id,
    targetLabel: cert.name,
    payload: { fingerprint: issued.fingerprintSha256 },
  })
  ctx.sse.broadcast({
    type: 'certificate.updated',
    entityId: cert.id,
    timestamp: Date.now(),
  })
  notifyCertificateSync(ctx, cert.id, version.version_number === 1
    ? 'issued'
    : 'renewed')
  await sendWebhook(
    ctx,
    version.version_number === 1
      ? 'certificate.issued'
      : 'certificate.renewed',
    {
      certificateId: cert.id,
      name: cert.name,
      fingerprint: issued.fingerprintSha256,
    },
  )
}

/** Revoke the active version of a certificate. */
export async function revokeCertificate(ctx: AppContext, cert: CertificateRow, reason: string): Promise<void> {
  const active = certRepo.activeVersion(ctx.db, cert.id)
  if (!active)
    throw new Error('Certificate has no active version to revoke')

  const issuer = issuersRepo.row(ctx.db, cert.issuer_id)
  if (issuer && issuer.kind !== 'local_ca') {
    const directoryUrl = getAcmeDirectoryUrl(issuer.kind as IssuerKind, issuer.directory_url)
    if (directoryUrl && issuer.account_private_key_enc) {
      const accountKeyPem = decryptSecret(ctx.config.masterKey, issuer.account_private_key_enc)
      await revokeWithAcme({
        directoryUrl,
        accountUrl: issuer.account_url,
        accountKeyPem,
        certPem: active.cert_pem,
        reason: REASON_CODES[reason] ?? 0,
      })
    }
  }

  ctx.db.run('UPDATE certificate_versions SET status = \'revoked\', reason = ? WHERE id = ?', [reason, active.id])
  audit(ctx, {
    actorType: 'user',
    actorName: 'admin',
    event: 'cert.revoked',
    targetType: 'certificate',
    targetId: cert.id,
    targetLabel: cert.name,
    payload: { reason },
  })
  ctx.sse.broadcast({
    type: 'certificate.updated',
    entityId: cert.id,
    timestamp: Date.now(),
  })
  notifyCertificateSync(ctx, cert.id, 'revoked')
  await sendWebhook(ctx, 'certificate.revoked', {
    certificateId: cert.id,
    name: cert.name,
    reason,
  })
}

/** Create a Local CA issuer (used by setup and admin issuer creation). */
export async function createLocalCaIssuer(
  ctx: AppContext,
  opts: { name: string, commonName: string, validityDays?: number },
) {
  const ca = await generateLocalCa({
    commonName: opts.commonName,
    validityDays: opts.validityDays,
  })
  const id = createId('issuer')
  const row = issuersRepo.create(ctx.db, {
    id,
    name: opts.name,
    kind: 'local_ca',
    environment: 'local',
    directory_url: null,
    email: null,
    eab_kid: null,
    eab_hmac_enc: null,
    account_url: null,
    account_private_key_enc: null,
    key_thumbprint: null,
    ca_cert_pem: ca.certPem,
    ca_private_key_enc: encryptSecret(ctx.config.masterKey, ca.privateKeyPem),
    ca_fingerprint: ca.fingerprintSha256,
    ca_not_after: ca.notAfter,
    status: 'valid',
  })
  ctx.sse.broadcast({
    type: 'issuer.updated',
    entityId: id,
    timestamp: Date.now(),
  })
  return row
}

/** Create an ACME issuer by registering an account. */
export async function createAcmeIssuer(
  ctx: AppContext,
  input: {
    name: string
    kind: IssuerKind
    directoryUrl?: string
    email?: string
    eabKid?: string
    eabHmacKey?: string
  },
) {
  const directoryUrl = getAcmeDirectoryUrl(input.kind, input.directoryUrl ?? null)
  if (!directoryUrl)
    throw new Error('Cannot resolve ACME directory URL for this issuer kind')
  const account = await registerAcmeAccount({
    directoryUrl,
    email: input.email,
    eabKid: input.eabKid,
    eabHmacKey: input.eabHmacKey,
  })
  const id = createId('issuer')
  const row = issuersRepo.create(ctx.db, {
    id,
    name: input.name,
    kind: input.kind,
    environment: issuerEnvironment(input.kind),
    directory_url: directoryUrl,
    email: input.email ?? null,
    eab_kid: input.eabKid ?? null,
    eab_hmac_enc: input.eabHmacKey
      ? encryptSecret(ctx.config.masterKey, input.eabHmacKey)
      : null,
    account_url: account.accountUrl,
    account_private_key_enc: encryptSecret(ctx.config.masterKey, account.privateKeyPem),
    key_thumbprint: account.keyThumbprint,
    ca_cert_pem: null,
    ca_private_key_enc: null,
    ca_fingerprint: null,
    ca_not_after: null,
    status: 'valid',
  })
  ctx.sse.broadcast({
    type: 'issuer.updated',
    entityId: id,
    timestamp: Date.now(),
  })
  return row
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export async function sendWebhook(
  ctx: AppContext,
  event: string,
  payload: unknown,
): Promise<'sent' | 'skipped' | 'failed'> {
  const settings = settingsRepo.get(ctx.db)
  if (!settings.webhookUrl)
    return 'skipped'
  if (!settings.webhookEvents.includes(event))
    return 'skipped'
  try {
    await fetch(settings.webhookUrl, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event,
        timestamp: Date.now(),
        payload,
      }),
    })
    return 'sent'
  }
  catch {
    // Webhook failures are non-fatal.
    return 'failed'
  }
}

interface ScheduledNotifyState {
  /** Active version ids that already emitted `certificate.expiring`. */
  expiringVersions: Set<string>
  /** Hosts already notified for the current silent episode. */
  silentHosts: Set<string>
}

const scheduledNotifyState = new WeakMap<AppContext, ScheduledNotifyState>()

function scheduledState(ctx: AppContext): ScheduledNotifyState {
  let state = scheduledNotifyState.get(ctx)
  if (!state) {
    state = {
      expiringVersions: new Set(),
      silentHosts: new Set(),
    }
    scheduledNotifyState.set(ctx, state)
  }
  return state
}

/**
 * A host check-in ends the current silent episode. The next time the host
 * goes silent, `host.silent` may fire again.
 */
export function noteHostCheckin(ctx: AppContext, hostId: string): void {
  scheduledState(ctx).silentHosts.delete(hostId)
}

/**
 * Emit scheduled webhooks at most once per active certificate version
 * (`certificate.expiring`) and once per silent episode (`host.silent`).
 * A delivery is recorded only after a webhook is actually attempted, so
 * enabling the event later still produces the first notification.
 */
async function emitScheduledWebhooks(ctx: AppContext): Promise<void> {
  const state = scheduledState(ctx)
  const settings = settingsRepo.get(ctx.db)
  const summaries = certRepo.list(ctx.db, {}, settings.renewalFraction)
  const activeVersionIds = new Set<string>()

  for (const summary of summaries) {
    const version = summary.activeVersion
    if (version)
      activeVersionIds.add(version.id)
    if (summary.validity !== 'expiring' || !version)
      continue
    if (state.expiringVersions.has(version.id))
      continue
    const result = await sendWebhook(ctx, 'certificate.expiring', {
      certificateId: summary.id,
      name: summary.name,
      commonName: summary.commonName,
      notAfter: version.notAfter,
    })
    if (result !== 'skipped')
      state.expiringVersions.add(version.id)
  }
  for (const versionId of [...state.expiringVersions]) {
    if (!activeVersionIds.has(versionId))
      state.expiringVersions.delete(versionId)
  }

  const hosts = hostsRepo.list(ctx.db, settings.checkinIntervalSeconds)
  const silentNow = new Set<string>()
  for (const host of hosts) {
    if (host.syncState !== 'silent')
      continue
    silentNow.add(host.id)
    if (state.silentHosts.has(host.id))
      continue
    const result = await sendWebhook(ctx, 'host.silent', {
      hostId: host.id,
      name: host.name,
      lastSeenAt: host.lastSeenAt,
    })
    if (result !== 'skipped')
      state.silentHosts.add(host.id)
  }
  for (const hostId of [...state.silentHosts]) {
    if (!silentNow.has(hostId))
      state.silentHosts.delete(hostId)
  }
}

// ---------------------------------------------------------------------------
// Renewal scheduler
// ---------------------------------------------------------------------------

export async function processDueJobs(ctx: AppContext): Promise<{ renewed: number, failed: number }> {
  const settings = settingsRepo.get(ctx.db)
  let renewed = 0
  let failed = 0
  for (;;) {
    const job = renewalRepo.claimNext(ctx.db, ctx.instanceId, Date.now(), ctx.inFlightRenewalJobIds)
    if (!job)
      break
    ctx.inFlightRenewalJobIds.add(job.id)
    try {
      const cert = certRepo.rowIncludeDeleted(ctx.db, job.certificate_id)
      if (!cert || cert.deleted_at !== null || certRepo.isRevoked(ctx.db, cert.id)) {
        renewalRepo.complete(ctx.db, job, 'done', null)
        continue
      }
      await renewCertificate(ctx, cert)
      renewalRepo.complete(ctx.db, job, 'done', null)
      renewed++
    }
    catch (e) {
      const message = e instanceof Error
        ? e.message
        : String(e)
      if (job.attempts >= job.max_attempts) {
        renewalRepo.complete(ctx.db, job, 'failed', message)
      }
      else {
        renewalRepo.retryLater(ctx.db, job, Date.now() + settings.retryBackoffSeconds * 1000, message)
      }
      failed++
      const cert = certRepo.rowIncludeDeleted(ctx.db, job.certificate_id)
      await sendWebhook(ctx, 'certificate.renew_failed', {
        certificateId: job.certificate_id,
        name: cert?.name ?? null,
        error: message,
      })
      audit(ctx, {
        actorType: 'system',
        actorName: 'system',
        event: 'cert.renew.failed',
        targetType: 'certificate',
        targetId: job.certificate_id,
        targetLabel: cert?.name ?? null,
        result: 'error',
        payload: { error: message },
      })
    }
    finally {
      ctx.inFlightRenewalJobIds.delete(job.id)
    }
  }
  return { renewed, failed }
}

export async function runRenewalSweep(ctx: AppContext): Promise<{ checked: number, renewed: number, failed: number }> {
  await emitScheduledWebhooks(ctx)
  const now = Date.now()
  const settings = settingsRepo.get(ctx.db)
  let checked = 0

  const summaries = certRepo.list(ctx.db, {}, settings.renewalFraction)
  for (const summary of summaries) {
    if (!summary.autoRenew || !summary.activeVersion || summary.renewsAt === null)
      continue
    if (summary.renewsAt > now)
      continue
    checked++
    renewalRepo.upsert(ctx.db, summary.id, now)
  }

  const { renewed, failed } = await processDueJobs(ctx)
  return { checked, renewed, failed }
}

export interface Scheduler {
  start: () => void
  stop: () => void
  runNow: () => Promise<{ checked: number, renewed: number, failed: number }>
}

export function createScheduler(ctx: AppContext, intervalMs = 60_000): Scheduler {
  let timer: ReturnType<typeof setInterval> | null = null
  let running = false
  let stopped = false

  const tick = async () => {
    if (running)
      return
    running = true
    try {
      await runRenewalSweep(ctx)
    }
    catch {
      // Sweep errors are logged via audit and never crash the loop.
    }
    finally {
      running = false
    }
  }

  return {
    start() {
      if (stopped)
        return
      if (timer)
        return
      timer = setInterval(() => {
        void tick()
      }, intervalMs)
      // Kick once shortly after boot.
      setTimeout(() => void tick(), 1000)
    },
    stop() {
      stopped = true
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    },
    async runNow() {
      return runRenewalSweep(ctx)
    },
  }
}

// ---------------------------------------------------------------------------
// Certificate detail assembly (with chain parsing)
// ---------------------------------------------------------------------------

export async function buildCertificateDetail(
  ctx: AppContext,
  cert: CertificateRow,
): Promise<import('@graft/contract').CertificateDetail | null> {
  const settings = settingsRepo.get(ctx.db)
  const summary = certRepo.summary(ctx.db, cert.id, settings.renewalFraction)
  if (!summary)
    return null

  const versions = certRepo.versions(ctx.db, cert.id)
  const active = certRepo.activeVersion(ctx.db, cert.id)

  let activeVersionDetail: import('@graft/contract').CertificateVersionDetail | null = null
  if (active) {
    const chain = await parseCertChain(active.fullchain_pem)
    activeVersionDetail = {
      id: active.id,
      certificateId: active.certificate_id,
      versionNumber: active.version_number,
      serial: active.serial,
      issuerCn: active.issuer_cn,
      keyType: active.key_type as import('@graft/contract').KeyType,
      notBefore: active.not_before,
      notAfter: active.not_after,
      fingerprintSha256: active.fingerprint_sha256,
      status: active.status,
      reason: active.reason,
      createdAt: active.created_at,
      certPem: active.cert_pem,
      chainPem: active.chain_pem,
      fullchainPem: active.fullchain_pem,
      chain,
    }
  }

  const hosts = certRepo
    .grantedHostIds(ctx.db, cert.id)
    .map((hostId) => {
      const grant = hostsRepo.grant(ctx.db, hostId, cert.id)!
      const expected = grant.pinned_version_id
        ? (certRepo.versionById(ctx.db, grant.pinned_version_id)?.fingerprint_sha256 ?? null)
        : active?.fingerprint_sha256 ?? null
      return {
        hostId: grant.host_id,
        hostName: hostsRepo.row(ctx.db, hostId)?.name ?? '',
        syncState: (grant.last_hook_exit_code !== null && grant.last_hook_exit_code !== 0
          ? 'apply_failed'
          : expected !== null && grant.applied_fingerprint === expected
            ? 'in_sync'
            : expected !== null
              ? 'behind'
              : 'never_seen') as import('@graft/contract').HostSyncState,
        appliedFingerprint: grant.applied_fingerprint,
        pulledFingerprint: grant.pulled_fingerprint,
        lastPullAt: grant.last_pull_at,
        lastHookExitCode: grant.last_hook_exit_code,
        lastHookError:
          grant.last_hook_exit_code !== null && grant.last_hook_exit_code !== 0
            ? grant.last_hook_output
            : null,
      }
    })

  const recentEvents = auditRepo.recent(ctx.db, 50).filter(e => e.targetId === cert.id)

  return {
    ...summary,
    activeVersionDetail,
    versions,
    hosts,
    recentEvents,
  }
}

export { createHttp01Store }
