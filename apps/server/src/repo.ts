import type {
  AgentCertManifestEntry,
  AuditLog,
  CertificateOperation,
  CertificateSummary,
  CertificateValidity,
  CertificateVersionSummary,
  DnsProvider,
  HostDetail,
  HostGrantView,
  HostSummary,
  HostSyncState,
  Issuer,
  PullEvent,
  PullEventType,
  Settings,
  TokenRecord,
  User,
} from '@graft/contract'
import type { Database } from 'bun:sqlite'
import type { AppContext } from './context'
import type { SettingsRow } from './db'
import {
  computeCertificateValidity,
  computeHostSyncState,
  computeRenewalAt,
  createId,
} from '@graft/contract'
import { decryptSecret, encryptSecret, sha256Hex } from './crypto'

// ---------------------------------------------------------------------------
// Row types (snake_case as stored in SQLite)
// ---------------------------------------------------------------------------

export interface UserRow {
  id: string
  username: string
  email: string
  password_hash: string
  role: 'admin' | 'operator' | 'viewer'
  created_at: number
  disabled: number
}

export interface SessionRow {
  id: string
  token_hash: string
  user_id: string
  created_at: number
  expires_at: number
  ip: string | null
  user_agent: string | null
}

export interface IssuerRow {
  id: string
  name: string
  kind: string
  environment: string
  directory_url: string | null
  email: string | null
  eab_kid: string | null
  eab_hmac_enc: string | null
  account_url: string | null
  account_private_key_enc: string | null
  key_thumbprint: string | null
  ca_cert_pem: string | null
  ca_private_key_enc: string | null
  ca_fingerprint: string | null
  ca_not_after: number | null
  status: 'valid' | 'pending' | 'error'
  created_at: number
}

export interface DnsProviderRow {
  id: string
  name: string
  type: string
  zones: string
  credentials_enc: string
  last_verified_at: number | null
  last_verify_status: 'ok' | 'error' | 'untested'
  created_at: number
}

export interface CertificateRow {
  id: string
  name: string
  common_name: string
  subject_alt_names: string
  issuer_id: string
  dns_provider_id: string | null
  challenge_type: string
  key_type: string
  validity_days: number
  auto_renew: number
  created_at: number
  deleted_at: number | null
}

export interface VersionRow {
  id: string
  certificate_id: string
  version_number: number
  serial: string
  issuer_cn: string | null
  key_type: string
  not_before: number
  not_after: number
  fingerprint_sha256: string
  cert_pem: string
  chain_pem: string
  fullchain_pem: string
  private_key_enc: string
  status: 'active' | 'superseded' | 'revoked' | 'expired'
  reason: string | null
  created_at: number
}

export interface HostRow {
  id: string
  name: string
  labels: string
  platform: string | null
  arch: string | null
  agent_version: string | null
  ip: string | null
  last_seen_at: number | null
  created_at: number
}

export interface GrantRow {
  id: string
  host_id: string
  certificate_id: string
  pinned_version_id: string | null
  pulled_fingerprint: string | null
  applied_fingerprint: string | null
  last_pull_at: number | null
  last_applied_at: number | null
  last_hook_exit_code: number | null
  last_hook_output: string | null
  created_at: number
}

export interface TokenRow {
  id: string
  prefix: string
  type: string
  host_id: string | null
  label: string | null
  scope: string
  token_hash: string
  created_at: number
  last_used_at: number | null
  expires_at: number | null
  revoked_at: number | null
  spent_at: number | null
}

export interface PullEventRow {
  id: string
  host_id: string
  certificate_id: string | null
  certificate_version_id: string | null
  event_type: string
  http_status: number | null
  fingerprint: string | null
  message: string | null
  created_at: number
}

export interface AuditRow {
  id: string
  actor_type: 'user' | 'host' | 'system'
  actor_id: string | null
  actor_name: string
  event: string
  target_type: string | null
  target_id: string | null
  target_label: string | null
  source_ip: string | null
  result: 'ok' | 'error'
  payload: string
  created_at: number
}

export interface RenewalJobRow {
  id: string
  certificate_id: string
  scheduled_at: number
  status: 'pending' | 'running' | 'done' | 'failed'
  attempts: number
  max_attempts: number
  locked_by: string | null
  locked_at: number | null
  error: string | null
  created_at: number
  started_at: number | null
  completed_at: number | null
}

function parseJson<T>(s: string | null, fallback: T): T {
  if (!s)
    return fallback
  try {
    return JSON.parse(s) as T
  }
  catch {
    return fallback
  }
}

function creds(ctx: AppContext, enc: string): Record<string, string> {
  return JSON.parse(decryptSecret(ctx.config.masterKey, enc)) as Record<string, string>
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

export function mapUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
    disabled: row.disabled === 1,
  }
}

function mapIssuer(row: IssuerRow, dependentCertCount: number): Issuer {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as Issuer['kind'],
    environment: row.environment as Issuer['environment'],
    directoryUrl: row.directory_url,
    email: row.email,
    accountUrl: row.account_url,
    eabKid: row.eab_kid,
    keyThumbprint: row.key_thumbprint,
    caNotAfter: row.ca_not_after,
    caFingerprint: row.ca_fingerprint,
    caCertPem: row.ca_cert_pem,
    status: row.status,
    dependentCertCount,
    createdAt: row.created_at,
  }
}

function credentialHint(credentials: Record<string, string>): string {
  const json = JSON.stringify(credentials)
  return `••••${sha256Hex(json).slice(-4)}`
}

function mapDnsProvider(ctx: AppContext, row: DnsProviderRow, dependentCertCount: number): DnsProvider {
  const credentials = creds(ctx, row.credentials_enc)
  return {
    id: row.id,
    name: row.name,
    type: row.type as DnsProvider['type'],
    zones: parseJson<string[]>(row.zones, []),
    credentialHint: credentialHint(credentials),
    lastVerifiedAt: row.last_verified_at,
    lastVerifyStatus: row.last_verify_status,
    dependentCertCount,
    createdAt: row.created_at,
  }
}

function versionStatusAt(row: VersionRow, now: number): CertificateVersionSummary['status'] {
  if (row.status === 'revoked')
    return 'revoked'
  if (row.status === 'superseded')
    return 'superseded'
  if (row.status === 'expired' || now >= row.not_after)
    return 'expired'
  return 'active'
}

function mapVersionSummary(row: VersionRow, now: number): CertificateVersionSummary {
  return {
    id: row.id,
    certificateId: row.certificate_id,
    versionNumber: row.version_number,
    serial: row.serial,
    issuerCn: row.issuer_cn,
    keyType: row.key_type as CertificateVersionSummary['keyType'],
    notBefore: row.not_before,
    notAfter: row.not_after,
    fingerprintSha256: row.fingerprint_sha256,
    status: versionStatusAt(row, now),
    reason: row.reason,
    createdAt: row.created_at,
  }
}

function mapHostSummary(row: HostRow, syncState: HostSyncState, granted: number, inSync: number): HostSummary {
  return {
    id: row.id,
    name: row.name,
    labels: parseJson<string[]>(row.labels, []),
    platform: row.platform,
    arch: row.arch,
    agentVersion: row.agent_version,
    ip: row.ip,
    syncState,
    grantedCertCount: granted,
    inSyncCertCount: inSync,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  }
}

function mapToken(row: TokenRow, hostName: string | null): TokenRecord {
  return {
    id: row.id,
    prefix: row.prefix,
    type: row.type as TokenRecord['type'],
    hostId: row.host_id,
    hostName,
    label: row.label,
    scope: row.scope,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    spentAt: row.spent_at,
  }
}

function mapPullEvent(
  row: PullEventRow,
  hostName: string | null,
  certificateName: string | null,
): PullEvent {
  return {
    id: row.id,
    hostId: row.host_id,
    hostName,
    certificateId: row.certificate_id,
    certificateName,
    versionId: row.certificate_version_id,
    eventType: row.event_type as PullEventType,
    httpStatus: row.http_status,
    fingerprint: row.fingerprint,
    message: row.message,
    createdAt: row.created_at,
  }
}

function mapAudit(row: AuditRow): AuditLog {
  return {
    id: row.id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    actorName: row.actor_name,
    event: row.event,
    targetType: row.target_type,
    targetId: row.target_id,
    targetLabel: row.target_label,
    sourceIp: row.source_ip,
    result: row.result,
    payload: parseJson<Record<string, unknown>>(row.payload, {}),
    createdAt: row.created_at,
  }
}

// ---------------------------------------------------------------------------
// Users & sessions
// ---------------------------------------------------------------------------

export const usersRepo = {
  count(db: Database): number {
    return (db.query('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n
  },

  findByIdentifier(db: Database, identifier: string): UserRow | null {
    return db
      .query<UserRow, [string, string]>('SELECT * FROM users WHERE username = ? OR email = ?')
      .get(identifier, identifier)
  },

  findById(db: Database, id: string): UserRow | null {
    return db.query<UserRow, [string]>('SELECT * FROM users WHERE id = ?').get(id)
  },

  create(
    db: Database,
    user: { id: string, username: string, email: string, passwordHash: string, role: string },
  ): User {
    const now = Date.now()
    db.run(
      'INSERT INTO users (id, username, email, password_hash, role, created_at, disabled) VALUES (?, ?, ?, ?, ?, ?, 0)',
      [
        user.id,
        user.username,
        user.email,
        user.passwordHash,
        user.role,
        now,
      ],
    )
    return mapUser(usersRepo.findById(db, user.id)!)
  },

  updatePassword(db: Database, id: string, passwordHash: string, keepSessionId: string | null = null): void {
    db.transaction(() => {
      db.run('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id])
      if (keepSessionId === null) {
        db.run('DELETE FROM sessions WHERE user_id = ?', [id])
      }
      else {
        db.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', [id, keepSessionId])
      }
    })()
  },
}

export const sessionsRepo = {
  create(
    db: Database,
    session: {
      id: string
      tokenHash: string
      userId: string
      expiresAt: number
      ip: string | null
      userAgent: string | null
    },
  ): void {
    db.run(
      'INSERT INTO sessions (id, token_hash, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        session.id,
        session.tokenHash,
        session.userId,
        Date.now(),
        session.expiresAt,
        session.ip,
        session.userAgent,
      ],
    )
  },

  findByTokenHash(db: Database, tokenHash: string): SessionRow | null {
    return db.query<SessionRow, [string]>('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash)
  },

  deleteByTokenHash(db: Database, tokenHash: string): void {
    db.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash])
  },

  deleteExpired(db: Database, now: number): void {
    db.run('DELETE FROM sessions WHERE expires_at <= ?', [now])
  },
}

// ---------------------------------------------------------------------------
// Issuers
// ---------------------------------------------------------------------------

function issuerDependentCount(db: Database, id: string): number {
  return (
    db
      .query<{ n: number }, [string]>(
        'SELECT COUNT(*) AS n FROM certificates WHERE issuer_id = ? AND deleted_at IS NULL',
      )
      .get(id)
      ?.n ?? 0
  )
}

export const issuersRepo = {
  list(db: Database): Issuer[] {
    const rows = db.query<IssuerRow, []>('SELECT * FROM issuers ORDER BY created_at ASC').all()
    return rows.map(r => mapIssuer(r, issuerDependentCount(db, r.id)))
  },

  get(db: Database, id: string): Issuer | null {
    const row = db.query<IssuerRow, [string]>('SELECT * FROM issuers WHERE id = ?').get(id)
    if (!row)
      return null
    return mapIssuer(row, issuerDependentCount(db, id))
  },

  row(db: Database, id: string): IssuerRow | null {
    return db.query<IssuerRow, [string]>('SELECT * FROM issuers WHERE id = ?').get(id)
  },

  create(db: Database, row: Omit<IssuerRow, 'id' | 'created_at'> & { id: string }): Issuer {
    const now = Date.now()
    db.run(
      `INSERT INTO issuers (
        id, name, kind, environment, directory_url, email, eab_kid, eab_hmac_enc,
        account_url, account_private_key_enc, key_thumbprint, ca_cert_pem,
        ca_private_key_enc, ca_fingerprint, ca_not_after, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.name,
        row.kind,
        row.environment,
        row.directory_url,
        row.email,
        row.eab_kid,
        row.eab_hmac_enc,
        row.account_url,
        row.account_private_key_enc,
        row.key_thumbprint,
        row.ca_cert_pem,
        row.ca_private_key_enc,
        row.ca_fingerprint,
        row.ca_not_after,
        row.status,
        now,
      ],
    )
    return issuersRepo.get(db, row.id)!
  },

  update(db: Database, id: string, changes: Partial<IssuerRow>): void {
    const keys = Object.keys(changes) as Array<keyof IssuerRow>
    if (keys.length === 0)
      return
    const sets = keys.map(k => `${k} = ?`).join(', ')
    const values = keys.map(k => changes[k] as string | number | null)
    db.run(`UPDATE issuers SET ${sets} WHERE id = ?`, [...values, id])
  },

  delete(db: Database, id: string): void {
    db.run('DELETE FROM issuers WHERE id = ?', [id])
  },

  dependentCount: issuerDependentCount,

  dependents(db: Database, id: string): Array<{ id: string, name: string, commonName: string }> {
    return db
      .query<{ id: string, name: string, common_name: string }, [string]>(
        'SELECT id, name, common_name FROM certificates WHERE issuer_id = ? AND deleted_at IS NULL ORDER BY created_at ASC',
      )
      .all(id)
      .map(r => ({ id: r.id, name: r.name, commonName: r.common_name }))
  },
}

// ---------------------------------------------------------------------------
// DNS providers
// ---------------------------------------------------------------------------

function dnsDependentCount(db: Database, id: string): number {
  return (
    db
      .query<{ n: number }, [string]>(
        'SELECT COUNT(*) AS n FROM certificates WHERE dns_provider_id = ? AND deleted_at IS NULL',
      )
      .get(id)
      ?.n ?? 0
  )
}

export const dnsRepo = {
  list(ctx: AppContext): DnsProvider[] {
    const rows = ctx.db.query<DnsProviderRow, []>('SELECT * FROM dns_providers ORDER BY created_at ASC').all()
    return rows.map(r => mapDnsProvider(ctx, r, dnsDependentCount(ctx.db, r.id)))
  },

  get(ctx: AppContext, id: string): DnsProvider | null {
    const row = ctx.db.query<DnsProviderRow, [string]>('SELECT * FROM dns_providers WHERE id = ?').get(id)
    if (!row)
      return null
    return mapDnsProvider(ctx, row, dnsDependentCount(ctx.db, id))
  },

  row(db: Database, id: string): DnsProviderRow | null {
    return db.query<DnsProviderRow, [string]>('SELECT * FROM dns_providers WHERE id = ?').get(id)
  },

  /** Decrypt and return the raw credentials for a provider (server-internal use only). */
  credentials(ctx: AppContext, id: string): Record<string, string> | null {
    const row = dnsRepo.row(ctx.db, id)
    if (!row)
      return null
    return creds(ctx, row.credentials_enc)
  },

  create(
    ctx: AppContext,
    input: { name: string, type: string, zones: string[], credentials: Record<string, string> },
  ): DnsProvider {
    const now = Date.now()
    const id = createId('dnsProvider')
    ctx.db.run(
      `INSERT INTO dns_providers (id, name, type, zones, credentials_enc, last_verified_at, last_verify_status, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, 'untested', ?)`,
      [
        id,
        input.name,
        input.type,
        JSON.stringify(input.zones),
        encryptSecret(ctx.config.masterKey, JSON.stringify(input.credentials)),
        now,
      ],
    )
    return dnsRepo.get(ctx, id)!
  },

  update(
    ctx: AppContext,
    id: string,
    changes: { name?: string, zones?: string[], credentials?: Record<string, string> },
  ): DnsProvider {
    if (changes.name !== undefined)
      ctx.db.run('UPDATE dns_providers SET name = ? WHERE id = ?', [changes.name, id])
    if (changes.zones !== undefined) {
      ctx.db.run('UPDATE dns_providers SET zones = ? WHERE id = ?', [
        JSON.stringify(changes.zones),
        id,
      ])
    }
    if (changes.credentials !== undefined) {
      ctx.db.run('UPDATE dns_providers SET credentials_enc = ?, last_verify_status = ? WHERE id = ?', [
        encryptSecret(ctx.config.masterKey, JSON.stringify(changes.credentials)),
        'untested',
        id,
      ])
    }
    return dnsRepo.get(ctx, id)!
  },

  setVerifyResult(db: Database, id: string, ok: boolean): void {
    db.run('UPDATE dns_providers SET last_verified_at = ?, last_verify_status = ? WHERE id = ?', [
      Date.now(),
      ok ? 'ok' : 'error',
      id,
    ])
  },

  delete(db: Database, id: string): void {
    db.run('DELETE FROM dns_providers WHERE id = ?', [id])
  },

  dependentCount: dnsDependentCount,

  dependents(db: Database, id: string): Array<{ id: string, name: string, commonName: string }> {
    return db
      .query<{ id: string, name: string, common_name: string }, [string]>(
        'SELECT id, name, common_name FROM certificates WHERE dns_provider_id = ? AND deleted_at IS NULL ORDER BY created_at ASC',
      )
      .all(id)
      .map(r => ({ id: r.id, name: r.name, commonName: r.common_name }))
  },
}

// ---------------------------------------------------------------------------
// Certificates & versions
// ---------------------------------------------------------------------------

function getActiveVersion(db: Database, certId: string): VersionRow | null {
  return db
    .query<VersionRow, [string]>(
      'SELECT * FROM certificate_versions WHERE certificate_id = ? AND status = \'active\' ORDER BY version_number DESC LIMIT 1',
    )
    .get(certId)
}

function getLatestVersion(db: Database, certId: string): VersionRow | null {
  return db
    .query<VersionRow, [string]>(
      'SELECT * FROM certificate_versions WHERE certificate_id = ? ORDER BY version_number DESC LIMIT 1',
    )
    .get(certId)
}

function getOperationAndError(
  db: Database,
  certId: string,
): { operation: CertificateOperation, lastError: CertificateSummary['lastError'] } {
  const rows = db
    .query<RenewalJobRow, [string]>(
      'SELECT * FROM renewal_jobs WHERE certificate_id = ? ORDER BY created_at DESC, id DESC',
    )
    .all(certId)
  const pending = rows.find(r => r.status === 'pending' || r.status === 'running')
  if (pending)
    return { operation: 'pending', lastError: null }
  const failed = rows.find(r => r.status === 'failed')
  if (failed) {
    return {
      operation: 'failed',
      lastError: {
        message: failed.error ?? 'Renewal failed',
        code: null,
        acmeType: null,
        acmeDetail: null,
        attempts: failed.attempts,
        nextRetryAt: null,
        occurredAt: failed.completed_at ?? Date.now(),
      },
    }
  }
  return { operation: 'idle', lastError: null }
}

function issuerName(db: Database, id: string): string {
  return db.query<{ name: string }, [string]>('SELECT name FROM issuers WHERE id = ?').get(id)?.name ?? ''
}

function dnsName(db: Database, id: string | null): string | null {
  if (!id)
    return null
  return db.query<{ name: string }, [string]>('SELECT name FROM dns_providers WHERE id = ?').get(id)?.name ?? null
}

function grantedHostCount(db: Database, certId: string): number {
  return (
    db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM host_grants WHERE certificate_id = ?').get(certId)?.n ?? 0
  )
}

function syncedHostCount(db: Database, certId: string, fingerprint: string | null): number {
  if (!fingerprint)
    return 0
  return (
    db
      .query<{ n: number }, [string, string]>(
        'SELECT COUNT(*) AS n FROM host_grants WHERE certificate_id = ? AND applied_fingerprint = ?',
      )
      .get(certId, fingerprint)
      ?.n ?? 0
  )
}

function mapCertificateSummary(
  db: Database,
  row: CertificateRow,
  now: number,
  renewalFraction: number,
): CertificateSummary {
  const active = getActiveVersion(db, row.id)
  const activeSummary = active
    ? mapVersionSummary(active, now)
    : null
  // Revoked certificates have no active row. Validity still follows the newest
  // version so a revoke is reported as `revoked` rather than `none`.
  const validitySource = active ?? getLatestVersion(db, row.id)
  const validity: CertificateValidity = computeCertificateValidity({
    hasVersion: validitySource !== null,
    versionStatus: validitySource?.status,
    notBefore: validitySource?.not_before,
    notAfter: validitySource?.not_after,
    now,
  })
  const { operation, lastError } = getOperationAndError(db, row.id)
  const renewsAt = active
    ? computeRenewalAt(active.not_before, active.not_after, renewalFraction)
    : null
  return {
    id: row.id,
    name: row.name,
    commonName: row.common_name,
    subjectAltNames: parseJson<string[]>(row.subject_alt_names, []),
    issuerId: row.issuer_id,
    issuerName: issuerName(db, row.issuer_id),
    issuerKind: (db.query<{ kind: string }, [string]>('SELECT kind FROM issuers WHERE id = ?').get(row.issuer_id)?.kind
      ?? 'local_ca') as CertificateSummary['issuerKind'],
    issuerEnvironment: (db.query<{ environment: string }, [string]>('SELECT environment FROM issuers WHERE id = ?').get(row.issuer_id)?.environment ?? 'local') as CertificateSummary['issuerEnvironment'],
    dnsProviderId: row.dns_provider_id,
    dnsProviderName: dnsName(db, row.dns_provider_id),
    challengeType: row.challenge_type as CertificateSummary['challengeType'],
    keyType: row.key_type as CertificateSummary['keyType'],
    validityDays: row.validity_days,
    autoRenew: row.auto_renew === 1,
    validity,
    operation,
    activeVersion: activeSummary,
    renewsAt,
    grantedHostCount: grantedHostCount(db, row.id),
    syncedHostCount: syncedHostCount(db, row.id, active?.fingerprint_sha256 ?? null),
    lastError,
    createdAt: row.created_at,
  }
}

export const certRepo = {
  list(
    db: Database,
    filters: { q?: string, status?: string, issuerId?: string, challenge?: string },
    renewalFraction: number,
  ): CertificateSummary[] {
    const clauses: string[] = ['deleted_at IS NULL']
    const params: (string | number)[] = []
    if (filters.q) {
      clauses.push('(name LIKE ? OR common_name LIKE ?)')
      params.push(`%${filters.q}%`, `%${filters.q}%`)
    }
    if (filters.issuerId) {
      clauses.push('issuer_id = ?')
      params.push(filters.issuerId)
    }
    if (filters.challenge) {
      clauses.push('challenge_type = ?')
      params.push(filters.challenge)
    }
    const rows = db
      .query<CertificateRow, (string | number)[]>(
        `SELECT * FROM certificates WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`,
      )
      .all(...params)
    const now = Date.now()
    const all = rows.map(r => mapCertificateSummary(db, r, now, renewalFraction))
    if (filters.status) {
      return all.filter(c => c.validity === filters.status || c.operation === filters.status)
    }
    return all
  },

  row(db: Database, id: string): CertificateRow | null {
    return db
      .query<CertificateRow, [string]>('SELECT * FROM certificates WHERE id = ? AND deleted_at IS NULL')
      .get(id)
  },

  rowIncludeDeleted(db: Database, id: string): CertificateRow | null {
    return db.query<CertificateRow, [string]>('SELECT * FROM certificates WHERE id = ?').get(id)
  },

  summary(db: Database, id: string, renewalFraction: number): CertificateSummary | null {
    const row = certRepo.row(db, id)
    if (!row)
      return null
    return mapCertificateSummary(db, row, Date.now(), renewalFraction)
  },

  activeVersion(db: Database, certId: string): VersionRow | null {
    return getActiveVersion(db, certId)
  },

  /** True when the newest version is revoked and nothing is currently active. */
  isRevoked(db: Database, certId: string): boolean {
    if (getActiveVersion(db, certId))
      return false
    const latest = db
      .query<{ status: string }, [string]>(
        'SELECT status FROM certificate_versions WHERE certificate_id = ? ORDER BY version_number DESC LIMIT 1',
      )
      .get(certId)
    return latest?.status === 'revoked'
  },

  versionById(db: Database, versionId: string): VersionRow | null {
    return db.query<VersionRow, [string]>('SELECT * FROM certificate_versions WHERE id = ?').get(versionId)
  },

  versions(db: Database, certId: string): CertificateVersionSummary[] {
    const now = Date.now()
    return db
      .query<VersionRow, [string]>(
        'SELECT * FROM certificate_versions WHERE certificate_id = ? ORDER BY version_number DESC',
      )
      .all(certId)
      .map(r => mapVersionSummary(r, now))
  },

  versionDetail(db: Database, versionId: string): { summary: CertificateVersionSummary, fullchainPem: string, chainPem: string, certPem: string } | null {
    const row = certRepo.versionById(db, versionId)
    if (!row)
      return null
    return {
      summary: mapVersionSummary(row, Date.now()),
      fullchainPem: row.fullchain_pem,
      chainPem: row.chain_pem,
      certPem: row.cert_pem,
    }
  },

  /**
   * Insert a new active version, superseding the previous active version.
   * Returns the created version row id.
   */
  createVersion(
    db: Database,
    input: {
      id: string
      certificateId: string
      versionNumber: number
      serial: string
      issuerCn: string | null
      keyType: string
      notBefore: number
      notAfter: number
      fingerprintSha256: string
      certPem: string
      chainPem: string
      fullchainPem: string
      privateKeyEnc: string
    },
  ): VersionRow {
    const tx = db.transaction(() => {
      db.run('UPDATE certificate_versions SET status = \'superseded\' WHERE certificate_id = ? AND status = \'active\'', [
        input.certificateId,
      ])
      db.run(
        `INSERT INTO certificate_versions (
          id, certificate_id, version_number, serial, issuer_cn, key_type, not_before, not_after,
          fingerprint_sha256, cert_pem, chain_pem, fullchain_pem, private_key_enc, status, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?)`,
        [
          input.id,
          input.certificateId,
          input.versionNumber,
          input.serial,
          input.issuerCn,
          input.keyType,
          input.notBefore,
          input.notAfter,
          input.fingerprintSha256,
          input.certPem,
          input.chainPem,
          input.fullchainPem,
          input.privateKeyEnc,
          Date.now(),
        ],
      )
    })
    tx()
    return certRepo.versionById(db, input.id)!
  },

  nextVersionNumber(db: Database, certId: string): number {
    const row = db
      .query<{ max: number | null }, [string]>('SELECT MAX(version_number) AS max FROM certificate_versions WHERE certificate_id = ?')
      .get(certId)
    return (row?.max ?? 0) + 1
  },

  create(
    db: Database,
    input: {
      id: string
      name: string
      commonName: string
      subjectAltNames: string[]
      issuerId: string
      dnsProviderId: string | null
      challengeType: string
      keyType: string
      validityDays: number
      autoRenew: boolean
    },
  ): CertificateRow {
    db.run(
      `INSERT INTO certificates (
        id, name, common_name, subject_alt_names, issuer_id, dns_provider_id,
        challenge_type, key_type, validity_days, auto_renew, created_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [
        input.id,
        input.name,
        input.commonName,
        JSON.stringify(input.subjectAltNames),
        input.issuerId,
        input.dnsProviderId,
        input.challengeType,
        input.keyType,
        input.validityDays,
        input.autoRenew ? 1 : 0,
        Date.now(),
      ],
    )
    return certRepo.row(db, input.id)!
  },

  update(db: Database, id: string, changes: { name?: string }): void {
    if (changes.name !== undefined)
      db.run('UPDATE certificates SET name = ? WHERE id = ?', [changes.name, id])
  },

  softDelete(db: Database, id: string): void {
    db.run('UPDATE certificates SET deleted_at = ? WHERE id = ?', [
      Date.now(),
      id,
    ])
  },

  /** Replace the set of hosts granted access to a certificate. */
  setHosts(db: Database, certId: string, hostIds: string[]): void {
    const tx = db.transaction(() => {
      db.run('DELETE FROM host_grants WHERE certificate_id = ?', [certId])
      for (const hostId of hostIds) {
        db.run(
          `INSERT INTO host_grants (id, host_id, certificate_id, pinned_version_id, created_at)
           VALUES (?, ?, ?, NULL, ?)
           ON CONFLICT(host_id, certificate_id) DO NOTHING`,
          [
            createId('grant'),
            hostId,
            certId,
            Date.now(),
          ],
        )
      }
    })
    tx()
  },

  grantedHostIds(db: Database, certId: string): string[] {
    return db
      .query<{ host_id: string }, [string]>('SELECT host_id FROM host_grants WHERE certificate_id = ?')
      .all(certId)
      .map(r => r.host_id)
  },
}

// ---------------------------------------------------------------------------
// Hosts & grants
// ---------------------------------------------------------------------------

function hostSyncInfo(db: Database, hostId: string): {
  granted: number
  inSync: number
  expected: Record<string, string | null>
  applied: Record<string, string | null>
  hasApplyFailure: boolean
} {
  const grants = db.query<GrantRow, [string]>('SELECT * FROM host_grants WHERE host_id = ?').all(hostId)
  const expected: Record<string, string | null> = {}
  const applied: Record<string, string | null> = {}
  let hasApplyFailure = false
  let inSync = 0
  for (const g of grants) {
    const version = g.pinned_version_id
      ? certRepo.versionById(db, g.pinned_version_id)
      : certRepo.activeVersion(db, g.certificate_id)
    const fp = version?.fingerprint_sha256 ?? null
    expected[g.certificate_id] = fp
    applied[g.certificate_id] = g.applied_fingerprint
    if (g.last_hook_exit_code !== null && g.last_hook_exit_code !== 0)
      hasApplyFailure = true
    if (fp !== null && g.applied_fingerprint === fp)
      inSync++
  }
  return {
    granted: grants.length,
    inSync,
    expected,
    applied,
    hasApplyFailure,
  }
}

function computeHostState(db: Database, host: HostRow, checkinInterval: number): HostSyncState {
  const info = hostSyncInfo(db, host.id)
  return computeHostSyncState({
    lastSeenAt: host.last_seen_at,
    expectedFingerprints: info.expected,
    appliedFingerprints: info.applied,
    hasApplyFailure: info.hasApplyFailure,
    checkinIntervalSeconds: checkinInterval,
  })
}

export const hostsRepo = {
  list(db: Database, checkinInterval: number): HostSummary[] {
    const rows = db.query<HostRow, []>('SELECT * FROM hosts ORDER BY created_at ASC').all()
    return rows.map((r) => {
      const info = hostSyncInfo(db, r.id)
      return mapHostSummary(r, computeHostState(db, r, checkinInterval), info.granted, info.inSync)
    })
  },

  row(db: Database, id: string): HostRow | null {
    return db.query<HostRow, [string]>('SELECT * FROM hosts WHERE id = ?').get(id)
  },

  summary(db: Database, id: string, checkinInterval: number): HostSummary | null {
    const row = hostsRepo.row(db, id)
    if (!row)
      return null
    const info = hostSyncInfo(db, id)
    return mapHostSummary(row, computeHostState(db, row, checkinInterval), info.granted, info.inSync)
  },

  create(db: Database, input: { id: string, name: string, labels: string[] }): HostRow {
    db.run('INSERT INTO hosts (id, name, labels, created_at) VALUES (?, ?, ?, ?)', [
      input.id,
      input.name,
      JSON.stringify(input.labels),
      Date.now(),
    ])
    return hostsRepo.row(db, input.id)!
  },

  update(db: Database, id: string, changes: { name?: string, labels?: string[] }): void {
    if (changes.name !== undefined)
      db.run('UPDATE hosts SET name = ? WHERE id = ?', [changes.name, id])
    if (changes.labels !== undefined) {
      db.run('UPDATE hosts SET labels = ? WHERE id = ?', [
        JSON.stringify(changes.labels),
        id,
      ])
    }
  },

  updateMeta(
    db: Database,
    id: string,
    meta: {
      platform?: string | null
      arch?: string | null
      agentVersion?: string | null
      ip?: string | null
      lastSeenAt?: number
    },
  ): void {
    const sets: string[] = []
    const vals: (string | number | null)[] = []
    if (meta.platform !== undefined) {
      sets.push('platform = ?')
      vals.push(meta.platform)
    }
    if (meta.arch !== undefined) {
      sets.push('arch = ?')
      vals.push(meta.arch)
    }
    if (meta.agentVersion !== undefined) {
      sets.push('agent_version = ?')
      vals.push(meta.agentVersion)
    }
    if (meta.ip !== undefined) {
      sets.push('ip = ?')
      vals.push(meta.ip)
    }
    if (meta.lastSeenAt !== undefined) {
      sets.push('last_seen_at = ?')
      vals.push(meta.lastSeenAt)
    }
    if (sets.length === 0)
      return
    db.run(`UPDATE hosts SET ${sets.join(', ')} WHERE id = ?`, [...vals, id])
  },

  delete(db: Database, id: string): void {
    db.run('DELETE FROM hosts WHERE id = ?', [id])
  },

  /** Replace all grants for a host. */
  setGrants(
    db: Database,
    hostId: string,
    grants: Array<{ certificateId: string, pinnedVersionId?: string | null }>,
  ): void {
    const tx = db.transaction(() => {
      db.run('DELETE FROM host_grants WHERE host_id = ?', [hostId])
      for (const g of grants) {
        db.run(
          `INSERT INTO host_grants (id, host_id, certificate_id, pinned_version_id, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          [
            createId('grant'),
            hostId,
            g.certificateId,
            g.pinnedVersionId ?? null,
            Date.now(),
          ],
        )
      }
    })
    tx()
  },

  grant(db: Database, hostId: string, certId: string): GrantRow | null {
    return db
      .query<GrantRow, [string, string]>('SELECT * FROM host_grants WHERE host_id = ? AND certificate_id = ?')
      .get(hostId, certId)
  },

  grantView(db: Database, grant: GrantRow): HostGrantView {
    const version = grant.pinned_version_id
      ? certRepo.versionById(db, grant.pinned_version_id)
      : certRepo.activeVersion(db, grant.certificate_id)
    const expected = version?.fingerprint_sha256 ?? null
    const cert = certRepo.rowIncludeDeleted(db, grant.certificate_id)
    const exitCode = grant.last_hook_exit_code
    return {
      id: grant.id,
      certificateId: grant.certificate_id,
      certificateName: cert?.name ?? '',
      commonName: cert?.common_name ?? '',
      pinnedVersionId: grant.pinned_version_id,
      expectedFingerprint: expected,
      pulledFingerprint: grant.pulled_fingerprint,
      appliedFingerprint: grant.applied_fingerprint,
      lastPullAt: grant.last_pull_at,
      lastAppliedAt: grant.last_applied_at,
      lastHookExitCode: exitCode,
      lastHookOutput: grant.last_hook_output,
      inSync: expected !== null && grant.applied_fingerprint === expected,
    }
  },

  grantsForHost(db: Database, hostId: string): HostGrantView[] {
    const grants = db.query<GrantRow, [string]>('SELECT * FROM host_grants WHERE host_id = ? ORDER BY created_at ASC').all(hostId)
    return grants.map(g => hostsRepo.grantView(db, g))
  },

  /** Update a grant's pulled fingerprint/timestamp after a bundle download. */
  markPulled(db: Database, grantId: string, fingerprint: string): void {
    db.run('UPDATE host_grants SET pulled_fingerprint = ?, last_pull_at = ? WHERE id = ?', [
      fingerprint,
      Date.now(),
      grantId,
    ])
  },

  applyStatus(
    db: Database,
    grant: GrantRow,
    status: { fingerprint?: string | null, versionId?: string | null, error?: string | null },
  ): void {
    const appliedFingerprint = status.fingerprint ?? grant.applied_fingerprint
    const lastAppliedAt = status.fingerprint
      ? Date.now()
      : grant.last_applied_at
    const exitCode = status.error ? 1 : 0
    const output = status.error ?? grant.last_hook_output
    db.run(
      `UPDATE host_grants SET applied_fingerprint = ?, last_applied_at = ?, last_hook_exit_code = ?, last_hook_output = ?
       WHERE id = ?`,
      [
        appliedFingerprint,
        lastAppliedAt,
        exitCode,
        output,
        grant.id,
      ],
    )
  },

  recordHook(
    db: Database,
    grant: GrantRow,
    hook: { exitCode: number, stdout: string, stderr: string },
  ): void {
    const output = hook.stderr || hook.stdout
    db.run('UPDATE host_grants SET last_hook_exit_code = ?, last_hook_output = ? WHERE id = ?', [
      hook.exitCode,
      output,
      grant.id,
    ])
  },
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export const tokensRepo = {
  create(
    db: Database,
    input: {
      id: string
      prefix: string
      type: string
      hostId: string | null
      label: string | null
      scope: string
      tokenHash: string
      expiresAt: number | null
    },
  ): TokenRow {
    db.run(
      `INSERT INTO tokens (id, prefix, type, host_id, label, scope, token_hash, created_at, expires_at, revoked_at, spent_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      [
        input.id,
        input.prefix,
        input.type,
        input.hostId,
        input.label,
        input.scope,
        input.tokenHash,
        Date.now(),
        input.expiresAt,
      ],
    )
    return tokensRepo.rowById(db, input.id)!
  },

  rowById(db: Database, id: string): TokenRow | null {
    return db.query<TokenRow, [string]>('SELECT * FROM tokens WHERE id = ?').get(id)
  },

  record(db: Database, id: string): TokenRecord | null {
    const row = tokensRepo.rowById(db, id)
    if (!row)
      return null
    const hostName = row.host_id
      ? (db.query<{ name: string }, [string]>('SELECT name FROM hosts WHERE id = ?').get(row.host_id)?.name ?? null)
      : null
    return mapToken(row, hostName)
  },

  list(db: Database, filters: { hostId?: string, type?: string }): TokenRecord[] {
    const clauses: string[] = []
    const params: string[] = []
    if (filters.hostId) {
      clauses.push('t.host_id = ?')
      params.push(filters.hostId)
    }
    if (filters.type) {
      clauses.push('t.type = ?')
      params.push(filters.type)
    }
    const where = clauses.length
      ? `WHERE ${clauses.join(' AND ')}`
      : ''
    const rows = db
      .query<TokenRow & { host_name: string | null }, string[]>(
        `SELECT t.*, h.name AS host_name FROM tokens t LEFT JOIN hosts h ON h.id = t.host_id ${where} ORDER BY t.created_at DESC`,
      )
      .all(...params)
    return rows.map(r => mapToken(r as TokenRow, (r as { host_name: string | null }).host_name))
  },

  listForHost(db: Database, hostId: string): TokenRecord[] {
    return tokensRepo.list(db, { hostId })
  },

  findByHash(db: Database, tokenHash: string): TokenRow | null {
    return db.query<TokenRow, [string]>('SELECT * FROM tokens WHERE token_hash = ?').get(tokenHash)
  },

  /** Atomically mark an enrollment token spent. Returns true if this call spent it. */
  spendEnrollment(db: Database, tokenId: string, now: number): boolean {
    const res = db
      .query<{ n: number }, [number, string, string]>(
        'UPDATE tokens SET spent_at = ? WHERE id = ? AND type = ? AND spent_at IS NULL',
      )
      .run(now, tokenId, 'enrollment')
    return res.changes > 0
  },

  touchUsed(db: Database, tokenId: string, now: number): void {
    db.run('UPDATE tokens SET last_used_at = ? WHERE id = ?', [now, tokenId])
  },

  revoke(db: Database, id: string): TokenRow | null {
    db.run('UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [
      Date.now(),
      id,
    ])
    return tokensRepo.rowById(db, id)
  },

  delete(db: Database, id: string): void {
    db.run('DELETE FROM tokens WHERE id = ?', [id])
  },
}

// ---------------------------------------------------------------------------
// Pull events
// ---------------------------------------------------------------------------

export const pullEventsRepo = {
  insert(
    db: Database,
    event: {
      id: string
      hostId: string
      certificateId: string | null
      versionId: string | null
      eventType: string
      httpStatus: number | null
      fingerprint: string | null
      message: string | null
    },
  ): void {
    db.run(
      `INSERT INTO pull_events (id, host_id, certificate_id, certificate_version_id, event_type, http_status, fingerprint, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        event.id,
        event.hostId,
        event.certificateId,
        event.versionId,
        event.eventType,
        event.httpStatus,
        event.fingerprint,
        event.message,
        Date.now(),
      ],
    )
  },

  listForHost(db: Database, hostId: string, limit: number): PullEvent[] {
    const rows = db
      .query<PullEventRow, [string, number]>(
        'SELECT * FROM pull_events WHERE host_id = ? ORDER BY created_at DESC LIMIT ?',
      )
      .all(hostId, limit)
    return rows.map((r) => {
      const hostName = db.query<{ name: string }, [string]>('SELECT name FROM hosts WHERE id = ?').get(r.host_id)?.name ?? null
      const certName = r.certificate_id
        ? (db.query<{ name: string }, [string]>('SELECT name FROM certificates WHERE id = ?').get(r.certificate_id)?.name ?? null)
        : null
      return mapPullEvent(r, hostName, certName)
    })
  },
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export interface AuditInput {
  actorType: 'user' | 'host' | 'system'
  actorId?: string | null
  actorName: string
  event: string
  targetType?: string | null
  targetId?: string | null
  targetLabel?: string | null
  sourceIp?: string | null
  result?: 'ok' | 'error'
  payload?: Record<string, unknown>
}

export const auditRepo = {
  insert(db: Database, input: AuditInput): AuditLog {
    const id = createId('auditLog')
    const now = Date.now()
    db.run(
      `INSERT INTO audit_logs (id, actor_type, actor_id, actor_name, event, target_type, target_id, target_label, source_ip, result, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.actorType,
        input.actorId ?? null,
        input.actorName,
        input.event,
        input.targetType ?? null,
        input.targetId ?? null,
        input.targetLabel ?? null,
        input.sourceIp ?? null,
        input.result ?? 'ok',
        JSON.stringify(input.payload ?? {}),
        now,
      ],
    )
    return auditRepo.byId(db, id)!
  },

  byId(db: Database, id: string): AuditLog | null {
    const row = db.query<AuditRow, [string]>('SELECT * FROM audit_logs WHERE id = ?').get(id)
    return row
      ? mapAudit(row)
      : null
  },

  list(
    db: Database,
    filters: { actor?: string, event?: string, target?: string, result?: string, limit?: number, cursor?: string },
  ): { items: AuditLog[], nextCursor: string | null } {
    const clauses: string[] = []
    const params: (string | number)[] = []
    if (filters.actor) {
      clauses.push('actor_name = ?')
      params.push(filters.actor)
    }
    if (filters.event) {
      clauses.push('event = ?')
      params.push(filters.event)
    }
    if (filters.target) {
      clauses.push('(target_id = ? OR target_label = ?)')
      params.push(filters.target, filters.target)
    }
    if (filters.result) {
      clauses.push('result = ?')
      params.push(filters.result)
    }
    if (filters.cursor) {
      clauses.push('(created_at < ? OR (created_at = ? AND id < ?))')
      const cursor = decodeCursor(filters.cursor)
      params.push(cursor.createdAt, cursor.createdAt, cursor.id)
    }
    const where = clauses.length
      ? `WHERE ${clauses.join(' AND ')}`
      : ''
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500)
    const rows = db
      .query<AuditRow, (string | number)[]>(
        `SELECT * FROM audit_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...params, limit + 1)
    const hasMore = rows.length > limit
    const page = hasMore
      ? rows.slice(0, limit)
      : rows
    const last = page[page.length - 1]
    return {
      items: page.map(mapAudit),
      nextCursor: hasMore && last
        ? encodeCursor(last.created_at, last.id)
        : null,
    }
  },

  allForExport(
    db: Database,
    filters: { actor?: string, event?: string, target?: string, result?: string },
  ): AuditLog[] {
    const clauses: string[] = []
    const params: (string | number)[] = []
    if (filters.actor) {
      clauses.push('actor_name = ?')
      params.push(filters.actor)
    }
    if (filters.event) {
      clauses.push('event = ?')
      params.push(filters.event)
    }
    if (filters.target) {
      clauses.push('(target_id = ? OR target_label = ?)')
      params.push(filters.target, filters.target)
    }
    if (filters.result) {
      clauses.push('result = ?')
      params.push(filters.result)
    }
    const where = clauses.length
      ? `WHERE ${clauses.join(' AND ')}`
      : ''
    return db
      .query<AuditRow, (string | number)[]>(`SELECT * FROM audit_logs ${where} ORDER BY created_at ASC, id ASC`)
      .all(...params)
      .map(mapAudit)
  },

  recent(db: Database, limit: number): AuditLog[] {
    return db
      .query<AuditRow, [number]>('SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(limit)
      .map(mapAudit)
  },
}

function encodeCursor(createdAt: number, id: string): string {
  return Buffer.from(`${createdAt}:${id}`, 'utf8').toString('base64url')
}

function decodeCursor(cursor: string): { createdAt: number, id: string } {
  const parts = Buffer.from(cursor, 'base64url').toString('utf8').split(':')
  return {
    createdAt: Number(parts[0]),
    id: parts[1] ?? '',
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const DEFAULT_SETTINGS = {
  publicUrl: 'http://localhost:4000',
  defaultLocale: 'en' as const,
  renewalFraction: 1 / 3,
  retryBackoffSeconds: 3600,
  checkinIntervalSeconds: 300,
  webhookUrl: null as string | null,
  webhookEvents: [] as string[],
  auditRetentionDays: 90,
}

export const settingsRepo = {
  row(db: Database): SettingsRow {
    let row = db.query<SettingsRow, []>('SELECT * FROM settings WHERE id = 1').get()
    if (!row) {
      db.run(
        `INSERT INTO settings (id, public_url, default_locale, renewal_fraction, retry_backoff_seconds, checkin_interval_seconds, webhook_url, webhook_events, audit_retention_days)
         VALUES (1, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        [
          DEFAULT_SETTINGS.publicUrl,
          DEFAULT_SETTINGS.defaultLocale,
          DEFAULT_SETTINGS.renewalFraction,
          DEFAULT_SETTINGS.retryBackoffSeconds,
          DEFAULT_SETTINGS.checkinIntervalSeconds,
          DEFAULT_SETTINGS.webhookUrl,
          DEFAULT_SETTINGS.auditRetentionDays,
        ],
      )
      row = db.query<SettingsRow, []>('SELECT * FROM settings WHERE id = 1').get()
    }
    return row!
  },

  get(db: Database): Settings {
    const r = settingsRepo.row(db)
    return {
      publicUrl: r.public_url,
      defaultLocale: r.default_locale as Settings['defaultLocale'],
      renewalFraction: r.renewal_fraction,
      retryBackoffSeconds: r.retry_backoff_seconds,
      checkinIntervalSeconds: r.checkin_interval_seconds,
      webhookUrl: r.webhook_url,
      webhookEvents: parseJson<string[]>(r.webhook_events, []),
      auditRetentionDays: r.audit_retention_days,
    }
  },

  update(db: Database, changes: Partial<Settings>): Settings {
    const r = settingsRepo.row(db)
    const next = {
      publicUrl: changes.publicUrl ?? r.public_url,
      defaultLocale: changes.defaultLocale ?? r.default_locale,
      renewalFraction: changes.renewalFraction ?? r.renewal_fraction,
      retryBackoffSeconds: changes.retryBackoffSeconds ?? r.retry_backoff_seconds,
      checkinIntervalSeconds: changes.checkinIntervalSeconds ?? r.checkin_interval_seconds,
      webhookUrl: changes.webhookUrl !== undefined
        ? changes.webhookUrl
        : r.webhook_url,
      webhookEvents: changes.webhookEvents ?? parseJson<string[]>(r.webhook_events, []),
      auditRetentionDays: changes.auditRetentionDays ?? r.audit_retention_days,
    }
    db.run(
      `UPDATE settings SET public_url = ?, default_locale = ?, renewal_fraction = ?, retry_backoff_seconds = ?,
       checkin_interval_seconds = ?, webhook_url = ?, webhook_events = ?, audit_retention_days = ? WHERE id = 1`,
      [
        next.publicUrl,
        next.defaultLocale,
        next.renewalFraction,
        next.retryBackoffSeconds,
        next.checkinIntervalSeconds,
        next.webhookUrl,
        JSON.stringify(next.webhookEvents),
        next.auditRetentionDays,
      ],
    )
    return settingsRepo.get(db)
  },
}

export function hostDetail(db: Database, hostId: string): HostDetail | null {
  const row = hostsRepo.row(db, hostId)
  if (!row)
    return null
  const info = hostSyncInfo(db, hostId)
  const syncState = computeHostState(db, row, settingsRepo.get(db).checkinIntervalSeconds)
  return {
    ...mapHostSummary(row, syncState, info.granted, info.inSync),
    grants: hostsRepo.grantsForHost(db, hostId),
    tokens: tokensRepo.listForHost(db, hostId),
    recentEvents: pullEventsRepo.listForHost(db, hostId, 50),
  }
}

// ---------------------------------------------------------------------------
// Renewal jobs
// ---------------------------------------------------------------------------

const LEASE_MS = 5 * 60 * 1000

export const renewalRepo = {
  resetRunningOnStartup(db: Database): void {
    db.run('UPDATE renewal_jobs SET status = \'pending\', locked_at = NULL, locked_by = NULL WHERE status = \'running\'')
  },

  upsert(db: Database, certId: string, scheduledAt: number): void {
    const existing = db
      .query<{ id: string }, [string]>(
        'SELECT id FROM renewal_jobs WHERE certificate_id = ? AND status IN (\'pending\',\'running\') ORDER BY scheduled_at LIMIT 1',
      )
      .get(certId)
    if (existing)
      return
    db.run(
      'INSERT INTO renewal_jobs (id, certificate_id, scheduled_at, status, created_at) VALUES (?, ?, ?, ?, ?)',
      [
        createId('renewalJob'),
        certId,
        scheduledAt,
        'pending',
        Date.now(),
      ],
    )
  },

  claimNext(
    db: Database,
    instanceId: string,
    now: number,
    inFlightJobIds: ReadonlySet<string> = new Set(),
  ): RenewalJobRow | null {
    return db
      .query<RenewalJobRow, [string, number, number, number, number, string]>(
        `UPDATE renewal_jobs
           SET status = 'running', locked_by = ?, locked_at = ?, started_at = ?, attempts = attempts + 1
         WHERE id = (
           SELECT id FROM renewal_jobs
            WHERE ((status = 'pending' AND scheduled_at <= ?)
               OR (status = 'running' AND locked_at IS NOT NULL AND locked_at < ?)
            ) AND id NOT IN (SELECT value FROM json_each(?))
            ORDER BY scheduled_at LIMIT 1
         )
         RETURNING *`,
      )
      .get(instanceId, now, now, now, now - LEASE_MS, JSON.stringify([...inFlightJobIds]))
  },

  complete(db: Database, job: RenewalJobRow, status: 'done' | 'failed', error: string | null): void {
    db.run(
      `UPDATE renewal_jobs SET status = ?, error = ?, completed_at = ?, locked_at = NULL, locked_by = NULL
       WHERE id = ? AND status = 'running' AND attempts = ?`,
      [
        status,
        error,
        Date.now(),
        job.id,
        job.attempts,
      ],
    )
  },

  retryLater(db: Database, job: RenewalJobRow, scheduledAt: number, error: string | null): void {
    db.run(
      `UPDATE renewal_jobs SET status = 'pending', error = ?, scheduled_at = ?, locked_at = NULL, locked_by = NULL
       WHERE id = ? AND status = 'running' AND attempts = ?`,
      [
        error,
        scheduledAt,
        job.id,
        job.attempts,
      ],
    )
  },

  /** Certs whose active version is due for renewal and not yet queued. */
  listDue(db: Database, now: number): CertificateRow[] {
    return db
      .query<CertificateRow, [number]>(
        `SELECT c.* FROM certificates c
         WHERE c.deleted_at IS NULL AND c.auto_renew = 1
           AND c.id NOT IN (SELECT certificate_id FROM renewal_jobs WHERE status IN ('pending','running'))
         ORDER BY c.created_at ASC`,
      )
      .all(now)
  },
}

// ---------------------------------------------------------------------------
// Convenience exports
// ---------------------------------------------------------------------------

export type { VersionRow as CertificateVersionRow }

export function manifestEntry(db: Database, grant: GrantRow): AgentCertManifestEntry {
  const cert = certRepo.rowIncludeDeleted(db, grant.certificate_id)
  const version = grant.pinned_version_id
    ? certRepo.versionById(db, grant.pinned_version_id)
    : certRepo.activeVersion(db, grant.certificate_id)
  return {
    certificateId: grant.certificate_id,
    name: cert?.name ?? '',
    commonName: cert?.common_name ?? '',
    subjectAltNames: cert
      ? parseJson<string[]>(cert.subject_alt_names, [])
      : [],
    versionId: version?.id ?? null,
    versionNumber: version?.version_number ?? null,
    fingerprint: version?.fingerprint_sha256 ?? null,
    notBefore: version?.not_before ?? null,
    notAfter: version?.not_after ?? null,
  }
}
