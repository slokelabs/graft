import type {
  CertificateOperation,
  CertificateValidity,
  HostSyncState,
} from './schemas'
import { DEFAULT_RENEWAL_FRACTION, EXPIRING_FRACTION } from './constants'

export function computeCertificateValidity(params: {
  hasVersion: boolean
  versionStatus?: 'active' | 'superseded' | 'revoked' | 'expired'
  notBefore?: number
  notAfter?: number
  now?: number
}): CertificateValidity {
  if (!params.hasVersion || params.notBefore == null || params.notAfter == null) {
    return 'none'
  }
  if (params.versionStatus === 'revoked') {
    return 'revoked'
  }
  const now = params.now ?? Date.now()
  if (now >= params.notAfter || params.versionStatus === 'expired') {
    return 'expired'
  }
  const total = Math.max(1, params.notAfter - params.notBefore)
  const remaining = params.notAfter - now
  if (remaining / total < EXPIRING_FRACTION) {
    return 'expiring'
  }
  return 'valid'
}

export function computeRenewalAt(
  notBefore: number,
  notAfter: number,
  fraction = DEFAULT_RENEWAL_FRACTION,
): number {
  const total = Math.max(1, notAfter - notBefore)
  return Math.floor(notAfter - total * fraction)
}

export type PrimaryBadge
  = | 'expired'
    | 'revoked'
    | 'failed'
    | 'expiring'
    | 'pending'
    | 'valid'
    | 'none'

const BADGE_SEVERITY: Record<PrimaryBadge, number> = {
  expired: 0,
  revoked: 1,
  failed: 2,
  expiring: 3,
  pending: 4,
  none: 5,
  valid: 6,
}

export function primaryCertificateBadge(
  validity: CertificateValidity,
  operation: CertificateOperation,
): PrimaryBadge {
  if (validity === 'expired')
    return 'expired'
  if (validity === 'revoked')
    return 'revoked'
  if (operation === 'failed')
    return 'failed'
  if (validity === 'expiring')
    return 'expiring'
  if (operation === 'pending')
    return 'pending'
  if (validity === 'valid')
    return 'valid'
  return 'none'
}

export function badgeSeverity(badge: PrimaryBadge): number {
  return BADGE_SEVERITY[badge]
}

export function computeHostSyncState(params: {
  lastSeenAt: number | null
  expectedFingerprints: Record<string, string | null>
  appliedFingerprints: Record<string, string | null>
  hasApplyFailure: boolean
  checkinIntervalSeconds: number
  now?: number
}): HostSyncState {
  if (params.lastSeenAt == null) {
    return 'never_seen'
  }
  const now = params.now ?? Date.now()
  if (params.hasApplyFailure) {
    return 'apply_failed'
  }
  const silentThresholdMs = params.checkinIntervalSeconds * 3 * 1000
  if (now - params.lastSeenAt > silentThresholdMs) {
    return 'silent'
  }
  for (const [certId, expected] of Object.entries(params.expectedFingerprints)) {
    if (!expected)
      continue
    if (params.appliedFingerprints[certId] !== expected) {
      return 'behind'
    }
  }
  return 'in_sync'
}

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Trim, lowercase, and drop one trailing DNS root dot. */
export function normalizeDnsName(value: string): string {
  let trimmed = value.trim().toLowerCase()
  if (trimmed.endsWith('.'))
    trimmed = trimmed.slice(0, -1)
  if (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length > 2) {
    const inner = trimmed.slice(1, -1)
    if (isIpv6(inner))
      return inner
  }
  return trimmed
}

function isIpv4(value: string): boolean {
  const parts = value.split('.')
  if (parts.length !== 4)
    return false
  return parts.every((part) => {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part))
      return false
    return Number(part) <= 255
  })
}

function isIpv6(value: string): boolean {
  if (!value.includes(':'))
    return false
  try {
    const hostname = new URL(`http://[${value}]`).hostname
    return hostname.startsWith('[') && hostname.endsWith(']')
  }
  catch {
    return false
  }
}

export function isIpAddress(value: string): boolean {
  return isIpv4(value) || isIpv6(value)
}

function isValidHostname(name: string): boolean {
  if (!name || name.length > 253 || name.includes('*'))
    return false
  const labels = name.split('.')
  if (!labels.every(label => DNS_LABEL.test(label)))
    return false
  const tld = labels[labels.length - 1] ?? ''
  return !/^\d+$/.test(tld)
}

function isValidWildcard(name: string): boolean {
  if (!name.startsWith('*.'))
    return false
  const base = name.slice(2)
  // `*.com` and `*` are not a single left-most label over a real domain.
  if (!base.includes('.') || base.includes('*'))
    return false
  return isValidHostname(base)
}

/** DNS name, single left-most wildcard, or IP address. */
export function isValidSubjectAltName(value: string): boolean {
  const name = normalizeDnsName(value)
  if (!name || name.length > 253)
    return false
  if (isIpAddress(name))
    return true
  if (name.includes('*'))
    return isValidWildcard(name)
  return isValidHostname(name)
}

function isPresentableHost(name: string): boolean {
  if (!name || name.includes('*'))
    return false
  return isIpAddress(name) || isValidHostname(name)
}

/**
 * RFC 6125 hostname matching against one SAN.
 * A wildcard matches exactly one left-most label (`*.example.com` matches
 * `api.example.com`, not `example.com` and not `a.b.example.com`). Partial wildcards,
 * `*.com`, and `*` do not match. One trailing root dot is ignored. Names with
 * empty labels, leading or trailing hyphens, or a label longer than 63
 * characters do not match.
 */
export function sanMatchesHostname(san: string, hostname: string): boolean {
  const normSan = normalizeDnsName(san)
  const normHost = normalizeDnsName(hostname)
  if (!isValidSubjectAltName(normSan) || !isPresentableHost(normHost))
    return false
  if (normSan === normHost)
    return true
  if (!normSan.startsWith('*.'))
    return false
  const suffix = normSan.slice(1) // ".example.com"
  if (!normHost.endsWith(suffix))
    return false
  const prefix = normHost.slice(0, normHost.length - suffix.length)
  return DNS_LABEL.test(prefix)
}

export function certificateCoversHostname(sans: string[], hostname: string): {
  matched: boolean
  matchedBy: string | null
} {
  for (const san of sans) {
    if (sanMatchesHostname(san, hostname)) {
      return { matched: true, matchedBy: san }
    }
  }
  return { matched: false, matchedBy: null }
}

export function hasWildcardSan(sans: string[]): boolean {
  return sans.some((san) => {
    const name = normalizeDnsName(san)
    return name.startsWith('*.') && isValidSubjectAltName(name)
  })
}
