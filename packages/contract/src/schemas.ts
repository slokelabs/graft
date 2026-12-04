import { z } from 'zod'
import { isValidSubjectAltName, normalizeDnsName } from './domain'

// --- Enums ---

export const UserRoleSchema = z.enum(['admin', 'operator', 'viewer'])
export type UserRole = z.infer<typeof UserRoleSchema>

export const IssuerKindSchema = z.enum([
  'local_ca',
  'letsencrypt_prod',
  'letsencrypt_staging',
  'zerossl',
  'custom_acme',
])
export type IssuerKind = z.infer<typeof IssuerKindSchema>

export const IssuerEnvironmentSchema = z.enum(['production', 'staging', 'local'])
export type IssuerEnvironment = z.infer<typeof IssuerEnvironmentSchema>

export const DnsProviderTypeSchema = z.enum([
  'cloudflare',
  'route53',
  'alidns',
  'webhook',
  'manual',
])
export type DnsProviderType = z.infer<typeof DnsProviderTypeSchema>

export const ChallengeTypeSchema = z.enum(['dns-01', 'http-01', 'local'])
export type ChallengeType = z.infer<typeof ChallengeTypeSchema>

export const KeyTypeSchema = z.enum([
  'ec-p256',
  'ec-p384',
  'rsa-2048',
  'rsa-4096',
])
export type KeyType = z.infer<typeof KeyTypeSchema>

export const CertificateValiditySchema = z.enum([
  'none',
  'valid',
  'expiring',
  'expired',
  'revoked',
])
export type CertificateValidity = z.infer<typeof CertificateValiditySchema>

export const CertificateOperationSchema = z.enum(['idle', 'pending', 'failed'])
export type CertificateOperation = z.infer<typeof CertificateOperationSchema>

export const CertificateVersionStatusSchema = z.enum([
  'active',
  'superseded',
  'revoked',
  'expired',
])
export type CertificateVersionStatus = z.infer<typeof CertificateVersionStatusSchema>

export const HostSyncStateSchema = z.enum([
  'in_sync',
  'behind',
  'apply_failed',
  'silent',
  'never_seen',
])
export type HostSyncState = z.infer<typeof HostSyncStateSchema>

export const TokenTypeSchema = z.enum(['enrollment', 'host', 'api'])
export type TokenKind = z.infer<typeof TokenTypeSchema>

export const PullEventTypeSchema = z.enum([
  'enroll',
  'pull',
  'not_modified',
  'deploy_ok',
  'deploy_error',
  'hook_ok',
  'hook_error',
  'heartbeat',
])
export type PullEventType = z.infer<typeof PullEventTypeSchema>

export const AuditResultSchema = z.enum(['ok', 'error'])
export type AuditResult = z.infer<typeof AuditResultSchema>

// --- Error Envelope ---

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
})
export type ApiError = z.infer<typeof ApiErrorSchema>

// --- Auth & Setup ---

export const UserSchema = z.object({
  id: z.string(),
  username: z.string(),
  email: z.string(),
  role: UserRoleSchema,
  createdAt: z.number(),
  disabled: z.boolean(),
})
export type User = z.infer<typeof UserSchema>

export const AuthStatusResponseSchema = z.object({
  needsSetup: z.boolean(),
  authenticated: z.boolean(),
  user: UserSchema.nullable(),
  publicUrl: z.string(),
})
export type AuthStatusResponse = z.infer<typeof AuthStatusResponseSchema>

/** http(s) only. Host may be a name, localhost, or an IP literal. */
export const PublicUrlSchema = z.url({ protocol: /^https?$/ })

export const SetupRequestSchema = z.object({
  username: z.string().min(2).max(64).regex(/^[\w.-]+$/),
  email: z.email(),
  password: z.string().min(8).max(128),
  publicUrl: PublicUrlSchema,
  createLocalCa: z.boolean().default(true),
})
export type SetupRequest = z.infer<typeof SetupRequestSchema>

export const LoginRequestSchema = z.object({
  identifier: z.string().min(1),
  password: z.string().min(1),
})
export type LoginRequest = z.infer<typeof LoginRequestSchema>

// --- Issuers (ACME Accounts & Local CAs) ---

export const IssuerSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: IssuerKindSchema,
  environment: IssuerEnvironmentSchema,
  directoryUrl: z.string().nullable(),
  email: z.string().nullable(),
  accountUrl: z.string().nullable(),
  eabKid: z.string().nullable(),
  keyThumbprint: z.string().nullable(),
  caNotAfter: z.number().nullable(),
  caFingerprint: z.string().nullable(),
  caCertPem: z.string().nullable(),
  status: z.enum(['valid', 'pending', 'error']),
  dependentCertCount: z.number().int().nonnegative(),
  createdAt: z.number(),
})
export type Issuer = z.infer<typeof IssuerSchema>

export const CreateIssuerRequestSchema = z.object({
  name: z.string().min(1).max(100),
  kind: IssuerKindSchema,
  directoryUrl: z.url().optional(),
  email: z.email().optional(),
  eabKid: z.string().min(1).optional(),
  eabHmacKey: z.string().min(1).optional(),
  caValidityDays: z.number().int().min(30).max(3650).optional(),
})
export type CreateIssuerRequest = z.infer<typeof CreateIssuerRequestSchema>

// --- DNS Providers ---

export const DnsProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: DnsProviderTypeSchema,
  zones: z.array(z.string()),
  credentialHint: z.string().nullable(),
  lastVerifiedAt: z.number().nullable(),
  lastVerifyStatus: z.enum(['ok', 'error', 'untested']),
  dependentCertCount: z.number().int().nonnegative(),
  createdAt: z.number(),
})
export type DnsProvider = z.infer<typeof DnsProviderSchema>

export const CreateDnsProviderRequestSchema = z.object({
  name: z.string().min(1).max(100),
  type: DnsProviderTypeSchema,
  zones: z.array(z.string().min(1)).default([]),
  credentials: z.record(z.string(), z.string()),
})
export type CreateDnsProviderRequest = z.infer<typeof CreateDnsProviderRequestSchema>

export const UpdateDnsProviderRequestSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  zones: z.array(z.string().min(1)).optional(),
  credentials: z.record(z.string(), z.string()).optional(),
})
export type UpdateDnsProviderRequest = z.infer<typeof UpdateDnsProviderRequestSchema>

// --- Certificates ---

export const ChainLinkSchema = z.object({
  role: z.enum(['leaf', 'intermediate', 'root']),
  subject: z.string(),
  issuer: z.string(),
  serial: z.string(),
  notBefore: z.number(),
  notAfter: z.number(),
  keyAlgorithm: z.string(),
  fingerprintSha256: z.string(),
  certPem: z.string(),
})
export type ChainLink = z.infer<typeof ChainLinkSchema>

export const CertificateVersionSummarySchema = z.object({
  id: z.string(),
  certificateId: z.string(),
  versionNumber: z.number().int().positive(),
  serial: z.string(),
  issuerCn: z.string().nullable(),
  keyType: KeyTypeSchema,
  notBefore: z.number(),
  notAfter: z.number(),
  fingerprintSha256: z.string(),
  status: CertificateVersionStatusSchema,
  reason: z.string().nullable(),
  createdAt: z.number(),
})
export type CertificateVersionSummary = z.infer<typeof CertificateVersionSummarySchema>

export const CertificateVersionDetailSchema = CertificateVersionSummarySchema.extend({
  certPem: z.string(),
  chainPem: z.string(),
  fullchainPem: z.string(),
  chain: z.array(ChainLinkSchema),
})
export type CertificateVersionDetail = z.infer<typeof CertificateVersionDetailSchema>

export const CertificateLastErrorSchema = z.object({
  message: z.string(),
  code: z.string().nullable(),
  acmeType: z.string().nullable(),
  acmeDetail: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  nextRetryAt: z.number().nullable(),
  occurredAt: z.number(),
})
export type CertificateLastError = z.infer<typeof CertificateLastErrorSchema>

export const CertificateSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  commonName: z.string(),
  subjectAltNames: z.array(z.string()),
  issuerId: z.string(),
  issuerName: z.string(),
  issuerKind: IssuerKindSchema,
  issuerEnvironment: IssuerEnvironmentSchema,
  dnsProviderId: z.string().nullable(),
  dnsProviderName: z.string().nullable(),
  challengeType: ChallengeTypeSchema,
  keyType: KeyTypeSchema,
  validityDays: z.number().int().positive(),
  autoRenew: z.boolean(),
  validity: CertificateValiditySchema,
  operation: CertificateOperationSchema,
  activeVersion: CertificateVersionSummarySchema.nullable(),
  renewsAt: z.number().nullable(),
  grantedHostCount: z.number().int().nonnegative(),
  syncedHostCount: z.number().int().nonnegative(),
  lastError: CertificateLastErrorSchema.nullable(),
  createdAt: z.number(),
})
export type CertificateSummary = z.infer<typeof CertificateSummarySchema>

export const CertificateHostAssignmentSchema = z.object({
  hostId: z.string(),
  hostName: z.string(),
  syncState: HostSyncStateSchema,
  appliedFingerprint: z.string().nullable(),
  pulledFingerprint: z.string().nullable(),
  lastPullAt: z.number().nullable(),
  lastHookExitCode: z.number().nullable(),
  lastHookError: z.string().nullable(),
})
export type CertificateHostAssignment = z.infer<typeof CertificateHostAssignmentSchema>

export const AuditLogSchema = z.object({
  id: z.string(),
  actorType: z.enum(['user', 'host', 'system']),
  actorId: z.string().nullable(),
  actorName: z.string(),
  event: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  targetLabel: z.string().nullable(),
  sourceIp: z.string().nullable(),
  result: AuditResultSchema,
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.number(),
})
export type AuditLog = z.infer<typeof AuditLogSchema>

export const CertificateDetailSchema = CertificateSummarySchema.extend({
  activeVersionDetail: CertificateVersionDetailSchema.nullable(),
  versions: z.array(CertificateVersionSummarySchema),
  hosts: z.array(CertificateHostAssignmentSchema),
  recentEvents: z.array(AuditLogSchema),
})
export type CertificateDetail = z.infer<typeof CertificateDetailSchema>

export const SubjectAltNameSchema = z.string()
  .min(1)
  .max(255)
  .refine(isValidSubjectAltName, { message: 'Invalid subject alternative name' })

export const SubjectAltNamesSchema = z.array(SubjectAltNameSchema).min(1).superRefine((sans, ctx) => {
  const seen = new Set<string>()
  sans.forEach((san, index) => {
    const key = normalizeDnsName(san)
    if (!key)
      return
    if (seen.has(key)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Duplicate subject alternative name',
        path: [index],
      })
    }
    seen.add(key)
  })
})

export const CreateCertificateRequestSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  subjectAltNames: SubjectAltNamesSchema,
  issuerId: z.string().min(1),
  dnsProviderId: z.string().min(1).nullable().optional(),
  challengeType: ChallengeTypeSchema,
  keyType: KeyTypeSchema.default('ec-p256'),
  validityDays: z.number().int().min(1).max(825).default(90),
  autoRenew: z.boolean().default(true),
  hostIds: z.array(z.string()).default([]),
  issueImmediately: z.boolean().default(true),
})
export type CreateCertificateRequest = z.infer<typeof CreateCertificateRequestSchema>

export const RevokeCertificateRequestSchema = z.object({
  confirmDomain: z.string().min(1),
  reason: z.enum([
    'unspecified',
    'key_compromise',
    'superseded',
    'cessation_of_operation',
  ]).default('unspecified'),
})
export type RevokeCertificateRequest = z.infer<typeof RevokeCertificateRequestSchema>

// --- Hosts & Tokens ---

export const HostGrantInputSchema = z.object({
  certificateId: z.string().min(1),
  pinnedVersionId: z.string().nullable().optional(),
})
export type HostGrantInput = z.infer<typeof HostGrantInputSchema>

export const HostGrantViewSchema = z.object({
  id: z.string(),
  certificateId: z.string(),
  certificateName: z.string(),
  commonName: z.string(),
  pinnedVersionId: z.string().nullable(),
  expectedFingerprint: z.string().nullable(),
  pulledFingerprint: z.string().nullable(),
  appliedFingerprint: z.string().nullable(),
  lastPullAt: z.number().nullable(),
  lastAppliedAt: z.number().nullable(),
  lastHookExitCode: z.number().nullable(),
  lastHookOutput: z.string().nullable(),
  inSync: z.boolean(),
})
export type HostGrantView = z.infer<typeof HostGrantViewSchema>

export const HostSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  labels: z.array(z.string()),
  platform: z.string().nullable(),
  arch: z.string().nullable(),
  agentVersion: z.string().nullable(),
  ip: z.string().nullable(),
  syncState: HostSyncStateSchema,
  grantedCertCount: z.number().int().nonnegative(),
  inSyncCertCount: z.number().int().nonnegative(),
  lastSeenAt: z.number().nullable(),
  createdAt: z.number(),
})
export type HostSummary = z.infer<typeof HostSummarySchema>

export const TokenRecordSchema = z.object({
  id: z.string(),
  prefix: z.string(),
  type: TokenTypeSchema,
  hostId: z.string().nullable(),
  hostName: z.string().nullable(),
  label: z.string().nullable(),
  scope: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  expiresAt: z.number().nullable(),
  revokedAt: z.number().nullable(),
  spentAt: z.number().nullable(),
})
export type TokenRecord = z.infer<typeof TokenRecordSchema>

export const PullEventSchema = z.object({
  id: z.string(),
  hostId: z.string(),
  hostName: z.string().nullable(),
  certificateId: z.string().nullable(),
  certificateName: z.string().nullable(),
  versionId: z.string().nullable(),
  eventType: PullEventTypeSchema,
  httpStatus: z.number().nullable(),
  fingerprint: z.string().nullable(),
  message: z.string().nullable(),
  createdAt: z.number(),
})
export type PullEvent = z.infer<typeof PullEventSchema>

export const HostDetailSchema = HostSummarySchema.extend({
  grants: z.array(HostGrantViewSchema),
  tokens: z.array(TokenRecordSchema),
  recentEvents: z.array(PullEventSchema),
})
export type HostDetail = z.infer<typeof HostDetailSchema>

export const CreateHostRequestSchema = z.object({
  name: z.string().min(1).max(120),
  labels: z.array(z.string()).default([]),
  grants: z.array(HostGrantInputSchema).default([]),
  issueEnrollmentToken: z.boolean().default(true),
})
export type CreateHostRequest = z.infer<typeof CreateHostRequestSchema>

export const CreateTokenRequestSchema = z.object({
  type: TokenTypeSchema,
  hostId: z.string().nullable().optional(),
  label: z.string().max(120).optional(),
  expiresInSeconds: z.number().int().positive().nullable().optional(),
})
export type CreateTokenRequest = z.infer<typeof CreateTokenRequestSchema>

export const IssuedTokenResponseSchema = z.object({
  record: TokenRecordSchema,
  plaintext: z.string(),
})
export type IssuedTokenResponse = z.infer<typeof IssuedTokenResponseSchema>

// --- Overview ---

export const AttentionItemSchema = z.object({
  id: z.string(),
  kind: z.enum(['certificate', 'host']),
  severity: z.enum(['critical', 'warning']),
  targetId: z.string(),
  targetName: z.string(),
  reasonCode: z.string(),
  detail: z.string(),
  nextActionAt: z.number().nullable(),
})
export type AttentionItem = z.infer<typeof AttentionItemSchema>

export const HorizonTickSchema = z.object({
  certificateId: z.string(),
  commonName: z.string(),
  notAfter: z.number(),
  renewsAt: z.number().nullable(),
  validity: CertificateValiditySchema,
  operation: CertificateOperationSchema,
})
export type HorizonTick = z.infer<typeof HorizonTickSchema>

export const OverviewResponseSchema = z.object({
  now: z.number(),
  counts: z.object({
    certificatesTotal: z.number().int(),
    certificatesValid: z.number().int(),
    certificatesExpiring: z.number().int(),
    certificatesExpired: z.number().int(),
    certificatesFailing: z.number().int(),
    certificatesAttention: z.number().int(),
    hostsTotal: z.number().int(),
    hostsInSync: z.number().int(),
    hostsAttention: z.number().int(),
  }),
  nextRenewalAt: z.number().nullable(),
  needsAttention: z.array(AttentionItemSchema),
  horizon: z.array(HorizonTickSchema),
  recentActivity: z.array(AuditLogSchema),
  onboarding: z.object({
    hasIssuer: z.boolean(),
    hasDnsProvider: z.boolean(),
    hasCertificate: z.boolean(),
    hasHost: z.boolean(),
  }),
})
export type OverviewResponse = z.infer<typeof OverviewResponseSchema>

// --- Settings ---

export const SettingsSchema = z.object({
  publicUrl: PublicUrlSchema,
  defaultLocale: z.enum(['en', 'zh']),
  renewalFraction: z.number().min(0.1).max(0.5),
  retryBackoffSeconds: z.number().int().min(30).max(86400),
  checkinIntervalSeconds: z.number().int().min(30).max(86400),
  webhookUrl: z.string().nullable(),
  webhookEvents: z.array(z.string()),
  auditRetentionDays: z.number().int().min(7).max(3650),
})
export type Settings = z.infer<typeof SettingsSchema>

export const UpdateSettingsRequestSchema = SettingsSchema.partial()
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>

// --- Agent Pull & Enroll Protocol ---

export const AgentCertManifestEntrySchema = z.object({
  certificateId: z.string(),
  name: z.string(),
  commonName: z.string(),
  subjectAltNames: z.array(z.string()),
  versionId: z.string().nullable(),
  versionNumber: z.number().int().nullable(),
  fingerprint: z.string().nullable(),
  notBefore: z.number().nullable(),
  notAfter: z.number().nullable(),
})
export type AgentCertManifestEntry = z.infer<typeof AgentCertManifestEntrySchema>

export const AgentConfigResponseSchema = z.object({
  host: z.object({
    id: z.string(),
    name: z.string(),
  }),
  checkinIntervalSeconds: z.number().int(),
  certificates: z.array(AgentCertManifestEntrySchema),
})
export type AgentConfigResponse = z.infer<typeof AgentConfigResponseSchema>

export const AgentEnrollRequestSchema = z.object({
  platform: z.string().optional(),
  arch: z.string().optional(),
  agentVersion: z.string().optional(),
  hostname: z.string().optional(),
})
export type AgentEnrollRequest = z.infer<typeof AgentEnrollRequestSchema>

export const AgentEnrollResponseSchema = AgentConfigResponseSchema.extend({
  hostToken: z.string(),
})
export type AgentEnrollResponse = z.infer<typeof AgentEnrollResponseSchema>

export const AgentBundleResponseSchema = z.object({
  certificateId: z.string(),
  versionId: z.string(),
  versionNumber: z.number().int(),
  commonName: z.string(),
  subjectAltNames: z.array(z.string()),
  serial: z.string(),
  fingerprint: z.string(),
  notBefore: z.number(),
  notAfter: z.number(),
  files: z.object({
    certificate: z.string(),
    chain: z.string(),
    fullchain: z.string(),
    privateKey: z.string(),
  }),
  checksums: z.object({
    certificate: z.string(),
    chain: z.string(),
    fullchain: z.string(),
    privateKey: z.string(),
  }),
})
export type AgentBundleResponse = z.infer<typeof AgentBundleResponseSchema>

export const AgentStatusReportSchema = z.object({
  agentVersion: z.string().optional(),
  platform: z.string().optional(),
  arch: z.string().optional(),
  certificates: z.array(
    z.object({
      certificateId: z.string(),
      versionId: z.string().nullable().optional(),
      fingerprint: z.string().nullable().optional(),
      status: z.enum([
        'pulled',
        'deployed',
        'not_modified',
        'deploy_error',
      ]),
      error: z.string().nullable().optional(),
    }),
  ).default([]),
  hooks: z.array(
    z.object({
      certificateId: z.string(),
      command: z.string().max(16_384).transform(value => value.slice(0, 4096)),
      exitCode: z.number().int(),
      stdout: z.string().max(262_144).default('').transform(value => value.slice(0, 65_536)),
      stderr: z.string().max(262_144).default('').transform(value => value.slice(0, 65_536)),
    }),
  ).default([]),
})
export type AgentStatusReport = z.infer<typeof AgentStatusReportSchema>

// --- SSE Events ---

export const SseEventSchema = z.object({
  type: z.enum([
    'connected',
    'certificate.updated',
    'host.updated',
    'issuer.updated',
    'dns.updated',
    'audit.created',
    'ping',
  ]),
  entityId: z.string().optional(),
  timestamp: z.number(),
})
export type SseEvent = z.infer<typeof SseEventSchema>
