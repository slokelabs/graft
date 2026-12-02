import { describe, expect, it } from 'bun:test'
import {
  createId,
  DEFAULT_RENEWAL_FRACTION,
  EXPIRING_FRACTION,
  ID_PREFIXES,
  TOKEN_PREFIXES,
} from './constants'
import {
  badgeSeverity,
  certificateCoversHostname,
  computeCertificateValidity,
  computeHostSyncState,
  computeRenewalAt,
  hasWildcardSan,
  isValidSubjectAltName,
  primaryCertificateBadge,
  sanMatchesHostname,
} from './domain'
import {
  CreateCertificateRequestSchema,
  PublicUrlSchema,
  SettingsSchema,
  SubjectAltNamesSchema,
  UpdateSettingsRequestSchema,
} from './schemas'

const DAY = 86_400_000
const NOW = 1_700_000_000_000
const ID_BODY = /^[0-9a-z]+$/i

describe('sanMatchesHostname', () => {
  it('matches exact names without case or a single trailing dot', () => {
    expect(sanMatchesHostname('api.example.com', 'api.example.com')).toBe(true)
    expect(sanMatchesHostname('API.Example.COM', 'api.example.com')).toBe(true)
    expect(sanMatchesHostname('api.example.com.', 'API.example.com')).toBe(true)
    expect(sanMatchesHostname('  api.example.com  ', 'api.example.com.')).toBe(true)
    expect(certificateCoversHostname(['API.Example.COM.'], 'api.example.com')).toEqual({
      matched: true,
      matchedBy: 'API.Example.COM.',
    })
  })

  it('matches one left-most wildcard label and nothing else', () => {
    expect(sanMatchesHostname('*.example.com', 'a.example.com')).toBe(true)
    expect(sanMatchesHostname('*.Example.COM.', 'API.example.com')).toBe(true)
    expect(sanMatchesHostname('*.example.com', 'example.com')).toBe(false)
    expect(sanMatchesHostname('*.example.com', 'a.b.example.com')).toBe(false)
    expect(sanMatchesHostname('*.example.com', 'example.com.evil')).toBe(false)
    expect(sanMatchesHostname('*.example.com', '.example.com')).toBe(false)
    expect(certificateCoversHostname(['*.example.com', 'example.com'], 'example.com')).toEqual({
      matched: true,
      matchedBy: 'example.com',
    })
    expect(certificateCoversHostname(['*.example.com', 'a.example.com'], 'a.example.com')).toEqual({
      matched: true,
      matchedBy: '*.example.com',
    })
    expect(certificateCoversHostname([], 'a.example.com')).toEqual({
      matched: false,
      matchedBy: null,
    })
  })

  it('rejects partial and malformed wildcards', () => {
    expect(sanMatchesHostname('*a.example.com', 'ba.example.com')).toBe(false)
    expect(sanMatchesHostname('*a.example.com', 'a.example.com')).toBe(false)
    expect(sanMatchesHostname('a*.example.com', 'ab.example.com')).toBe(false)
    expect(sanMatchesHostname('*.*.example.com', 'a.b.example.com')).toBe(false)
    expect(sanMatchesHostname('foo.*.example.com', 'foo.bar.example.com')).toBe(false)
    expect(sanMatchesHostname('*.com', 'a.com')).toBe(false)
    expect(sanMatchesHostname('*.com', 'a.b.com')).toBe(false)
    expect(sanMatchesHostname('*', 'example.com')).toBe(false)
    expect(sanMatchesHostname('*', '*')).toBe(false)
    expect(hasWildcardSan(['example.com', '*.example.com'])).toBe(true)
    expect(hasWildcardSan([
      '*a.example.com',
      '*.com',
      '*.*.example.com',
      '*',
    ])).toBe(false)
    expect(hasWildcardSan([])).toBe(false)
  })

  it('rejects empty names, hyphen edges, and labels longer than 63 characters', () => {
    expect(sanMatchesHostname('', '')).toBe(false)
    expect(sanMatchesHostname('   ', 'example.com')).toBe(false)
    expect(sanMatchesHostname('.', 'example.com')).toBe(false)
    expect(sanMatchesHostname('example.com..', 'example.com')).toBe(false)
    expect(sanMatchesHostname('-api.example.com', '-api.example.com')).toBe(false)
    expect(sanMatchesHostname('api-.example.com', 'api-.example.com')).toBe(false)
    expect(sanMatchesHostname('api.example-.com', 'api.example-.com')).toBe(false)
    const tooLong = `${'a'.repeat(64)}.example.com`
    const maxLabel = `${'a'.repeat(63)}.example.com`
    expect(sanMatchesHostname(tooLong, tooLong)).toBe(false)
    expect(sanMatchesHostname(maxLabel, maxLabel.toUpperCase())).toBe(true)
    expect(isValidSubjectAltName(tooLong)).toBe(false)
    expect(isValidSubjectAltName(maxLabel)).toBe(true)
  })

  it('matches IP literals exactly, including bracketed and mixed-case IPv6', () => {
    expect(sanMatchesHostname('127.0.0.1', '127.0.0.1')).toBe(true)
    expect(sanMatchesHostname('2001:DB8::1', '2001:db8::1')).toBe(true)
    expect(sanMatchesHostname('[::1]', '::1')).toBe(true)
    expect(sanMatchesHostname('127.0.0.1', '127.0.0.2')).toBe(false)
    expect(sanMatchesHostname('*.0.0.1', '1.0.0.1')).toBe(false)
    expect(isValidSubjectAltName('127.0.0.1')).toBe(true)
    expect(isValidSubjectAltName('::1')).toBe(true)
    expect(isValidSubjectAltName('256.1.1.1')).toBe(false)
    expect(isValidSubjectAltName('127.0.0.01')).toBe(false)
  })
})

describe('createId', () => {
  it('prefixes a unique body drawn from the id alphabet', () => {
    const ids = new Set<string>()
    for (const kind of Object.keys(ID_PREFIXES) as Array<keyof typeof ID_PREFIXES>) {
      const id = createId(kind)
      expect(id.startsWith(`${ID_PREFIXES[kind]}_`)).toBe(true)
      expect(id.slice(ID_PREFIXES[kind].length + 1)).toMatch(ID_BODY)
      expect(id.length).toBe(ID_PREFIXES[kind].length + 1 + 14)
      ids.add(id)
    }
    expect(ids.size).toBe(Object.keys(ID_PREFIXES).length)

    const batch = new Set(Array.from({ length: 200 }, () => createId('certificate')))
    expect(batch.size).toBe(200)
    for (const id of batch) {
      expect(id).toMatch(/^cert_[0-9A-Za-z]{14}$/)
    }
  })

  it('honors a custom length and rejects lengths outside 1..128', () => {
    expect(createId('token', 4)).toMatch(/^tok_[0-9A-Za-z]{4}$/)
    expect(createId('host', 1)).toMatch(/^host_[0-9A-Za-z]$/)
    expect(() => createId('user', 0)).toThrow(RangeError)
    expect(() => createId('user', -1)).toThrow(RangeError)
    expect(() => createId('user', 1.5)).toThrow(RangeError)
    expect(() => createId('user', 129)).toThrow(RangeError)
  })

  it('keeps token prefixes distinct and stable', () => {
    expect(TOKEN_PREFIXES).toEqual({
      enrollment: 'gft_enr_',
      host: 'gft_hst_',
      api: 'gft_api_',
    })
    const values = Object.values(TOKEN_PREFIXES)
    expect(new Set(values).size).toBe(values.length)
    for (const prefix of values) {
      expect(prefix.startsWith('gft_')).toBe(true)
      expect(prefix.endsWith('_')).toBe(true)
    }
    expect(new Set(Object.values(ID_PREFIXES)).size).toBe(Object.keys(ID_PREFIXES).length)
  })
})

describe('certificate validity and renewal boundaries', () => {
  it('treats the notAfter instant as expired and the notBefore instant as valid', () => {
    const notBefore = NOW - 40 * DAY
    const notAfter = NOW + 50 * DAY
    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'active',
      notBefore,
      notAfter,
      now: NOW,
    })).toBe('valid')

    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'active',
      notBefore: NOW,
      notAfter: NOW + 90 * DAY,
      now: NOW,
    })).toBe('valid')

    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'active',
      notBefore: NOW - 90 * DAY,
      notAfter: NOW,
      now: NOW,
    })).toBe('expired')

    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'active',
      notBefore: NOW - 90 * DAY,
      notAfter: NOW + 1,
      now: NOW,
    })).not.toBe('expired')
  })

  it('flips to expiring only once remaining life drops below the fraction', () => {
    const notBefore = NOW - 75 * DAY
    const notAfter = NOW + 25 * DAY
    const total = notAfter - notBefore
    expect(total).toBe(100 * DAY)
    expect((notAfter - NOW) / total).toBe(EXPIRING_FRACTION)
    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'active',
      notBefore,
      notAfter,
      now: NOW,
    })).toBe('valid')
    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'active',
      notBefore,
      notAfter,
      now: NOW + 1,
    })).toBe('expiring')
  })

  it('keeps revocation ahead of expiry and honors an explicit expired status', () => {
    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'revoked',
      notBefore: NOW - 90 * DAY,
      notAfter: NOW - DAY,
      now: NOW,
    })).toBe('revoked')
    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'expired',
      notBefore: NOW - DAY,
      notAfter: NOW + 90 * DAY,
      now: NOW,
    })).toBe('expired')
    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'active',
      notBefore: NOW + DAY,
      notAfter: NOW + 90 * DAY,
      now: NOW,
    })).toBe('valid')
    expect(computeCertificateValidity({
      hasVersion: false,
      notBefore: NOW,
      notAfter: NOW + DAY,
      now: NOW,
    })).toBe('none')
    expect(computeCertificateValidity({
      hasVersion: true,
      versionStatus: 'active',
      notAfter: NOW + DAY,
      now: NOW,
    })).toBe('none')
  })

  it('places renewsAt so the configured fraction of life is still remaining', () => {
    const notBefore = NOW
    const notAfter = NOW + 90 * DAY
    const renewsAt = computeRenewalAt(notBefore, notAfter, DEFAULT_RENEWAL_FRACTION)
    const total = notAfter - notBefore
    expect(renewsAt).toBe(Math.floor(notAfter - total * DEFAULT_RENEWAL_FRACTION))
    expect((notAfter - renewsAt) / total).toBeLessThanOrEqual(DEFAULT_RENEWAL_FRACTION + 1e-12)
    expect((notAfter - (renewsAt - 1)) / total).toBeGreaterThan(DEFAULT_RENEWAL_FRACTION)
    expect(computeRenewalAt(notBefore, notAfter, 0.5)).toBe(notBefore + 45 * DAY)
    expect(computeRenewalAt(notBefore, notAfter, 0)).toBe(notAfter)
    expect(computeRenewalAt(notBefore, notAfter, 1)).toBe(notBefore)
    expect(computeRenewalAt(NOW, NOW, 1 / 3)).toBe(NOW - 1)
  })

  it('ranks the primary badge by severity', () => {
    expect(primaryCertificateBadge('expired', 'failed')).toBe('expired')
    expect(primaryCertificateBadge('revoked', 'pending')).toBe('revoked')
    expect(primaryCertificateBadge('valid', 'failed')).toBe('failed')
    expect(primaryCertificateBadge('expiring', 'pending')).toBe('expiring')
    expect(primaryCertificateBadge('valid', 'pending')).toBe('pending')
    expect(primaryCertificateBadge('valid', 'idle')).toBe('valid')
    expect(primaryCertificateBadge('none', 'idle')).toBe('none')
    expect(primaryCertificateBadge('none', 'failed')).toBe('failed')
    const order = [
      'expired',
      'revoked',
      'failed',
      'expiring',
      'pending',
      'none',
      'valid',
    ] as const
    for (let i = 1; i < order.length; i++) {
      expect(badgeSeverity(order[i]!)).toBeGreaterThan(badgeSeverity(order[i - 1]!))
    }
  })
})

describe('computeHostSyncState', () => {
  const base = {
    expectedFingerprints: { cert_1: 'sha256:aaa' },
    appliedFingerprints: { cert_1: 'sha256:aaa' },
    hasApplyFailure: false,
    checkinIntervalSeconds: 300,
    now: NOW,
  }

  it('distinguishes never seen, silent, behind, apply failure, and in sync', () => {
    expect(computeHostSyncState({ ...base, lastSeenAt: null })).toBe('never_seen')
    expect(computeHostSyncState({
      ...base,
      lastSeenAt: null,
      hasApplyFailure: true,
    })).toBe('never_seen')

    expect(computeHostSyncState({ ...base, lastSeenAt: NOW - 60_000 })).toBe('in_sync')
    expect(computeHostSyncState({
      ...base,
      lastSeenAt: NOW - 60_000,
      expectedFingerprints: { cert_1: 'sha256:bbb', cert_2: null },
      appliedFingerprints: { cert_1: 'sha256:aaa', cert_extra: 'sha256:zzz' },
    })).toBe('behind')
    expect(computeHostSyncState({
      ...base,
      lastSeenAt: NOW - 60_000,
      expectedFingerprints: {},
      appliedFingerprints: {},
    })).toBe('in_sync')

    expect(computeHostSyncState({
      ...base,
      lastSeenAt: NOW - 60_000,
      hasApplyFailure: true,
      expectedFingerprints: { cert_1: 'sha256:bbb' },
    })).toBe('apply_failed')
  })

  it('goes silent only after the check-in window is exceeded', () => {
    const threshold = 300 * 3 * 1000
    expect(computeHostSyncState({
      ...base,
      lastSeenAt: NOW - threshold,
    })).toBe('in_sync')
    expect(computeHostSyncState({
      ...base,
      lastSeenAt: NOW - threshold - 1,
    })).toBe('silent')
    expect(computeHostSyncState({
      ...base,
      lastSeenAt: NOW - threshold - 1,
      hasApplyFailure: true,
      expectedFingerprints: { cert_1: 'sha256:other' },
    })).toBe('apply_failed')
    expect(computeHostSyncState({
      ...base,
      lastSeenAt: NOW - threshold - 1,
      expectedFingerprints: { cert_1: 'sha256:other' },
    })).toBe('silent')
  })
})

function certificateRequest(sans: string[]) {
  return {
    subjectAltNames: sans,
    issuerId: 'iss_test',
    challengeType: 'dns-01' as const,
    dnsProviderId: 'dns_test',
  }
}

describe('zod schema edges', () => {
  it('accepts DNS names, a single left-most wildcard, and IP addresses', () => {
    const parsed = SubjectAltNamesSchema.parse([
      'Example.COM.',
      '*.example.com',
      '127.0.0.1',
      '::1',
      'localhost',
    ])
    expect(parsed).toEqual([
      'Example.COM.',
      '*.example.com',
      '127.0.0.1',
      '::1',
      'localhost',
    ])
    expect(CreateCertificateRequestSchema.safeParse(certificateRequest([
      'api.example.com',
      '*.api.example.com',
    ])).success).toBe(true)
  })

  it('rejects duplicates, invalid characters, and malformed wildcards', () => {
    expect(SubjectAltNamesSchema.safeParse(['example.com', 'Example.COM']).success).toBe(false)
    expect(SubjectAltNamesSchema.safeParse(['example.com', 'example.com.']).success).toBe(false)
    expect(SubjectAltNamesSchema.safeParse(['2001:DB8::1', '2001:db8::1']).success).toBe(false)
    expect(SubjectAltNamesSchema.safeParse([]).success).toBe(false)
    const rejected = [
      '',
      ' ',
      '*.com',
      '*',
      '*a.example.com',
      'a*.example.com',
      '*.*.example.com',
      'foo_bar.example.com',
      'exa mple.com',
      '-bad.example.com',
      'bad-.example.com',
      `${'a'.repeat(64)}.example.com`,
      '256.1.1.1',
      'münchen.example.com',
    ]
    expect(rejected.map(san => SubjectAltNamesSchema.safeParse([san]).success)).toEqual(
      rejected.map(() => false),
    )
  })

  it('bounds renewalFraction and restricts publicUrl to http(s)', () => {
    expect(SettingsSchema.safeParse(settings(0)).success).toBe(false)
    expect(SettingsSchema.safeParse(settings(1)).success).toBe(false)
    expect(SettingsSchema.safeParse(settings(-0.1)).success).toBe(false)
    expect(SettingsSchema.safeParse(settings(1.5)).success).toBe(false)
    expect(SettingsSchema.safeParse(settings(0.099)).success).toBe(false)
    expect(SettingsSchema.safeParse(settings(0.501)).success).toBe(false)
    expect(SettingsSchema.safeParse(settings(Number.NaN)).success).toBe(false)
    expect(SettingsSchema.safeParse(settings(0.1)).success).toBe(true)
    expect(SettingsSchema.safeParse(settings(0.5)).success).toBe(true)
    expect(SettingsSchema.safeParse(settings(1 / 3)).success).toBe(true)
    expect(UpdateSettingsRequestSchema.safeParse({ renewalFraction: 0 }).success).toBe(false)
    expect(UpdateSettingsRequestSchema.safeParse({ renewalFraction: 0.25 }).success).toBe(true)

    expect(PublicUrlSchema.safeParse('http://localhost:4000').success).toBe(true)
    expect(PublicUrlSchema.safeParse('https://example.com/graft').success).toBe(true)
    expect(PublicUrlSchema.safeParse('http://127.0.0.1:8080').success).toBe(true)
    expect(PublicUrlSchema.safeParse('http://[::1]:4000').success).toBe(true)
    expect(PublicUrlSchema.safeParse('ftp://example.com').success).toBe(false)
    expect(PublicUrlSchema.safeParse('javascript:alert(1)').success).toBe(false)
    expect(PublicUrlSchema.safeParse('http://').success).toBe(false)
    expect(PublicUrlSchema.safeParse('not a url').success).toBe(false)
    expect(SettingsSchema.safeParse({
      ...settings(1 / 3),
      publicUrl: 'ftp://files.example',
    }).success).toBe(false)
  })
})

function settings(renewalFraction: number) {
  return {
    publicUrl: 'http://localhost:4000',
    defaultLocale: 'en' as const,
    renewalFraction,
    retryBackoffSeconds: 60,
    checkinIntervalSeconds: 300,
    webhookUrl: null,
    webhookEvents: [],
    auditRetentionDays: 90,
  }
}
