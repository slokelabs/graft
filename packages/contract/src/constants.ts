import rootPkg from '../../../package.json' with { type: 'json' }

export const GRAFT_VERSION: string = rootPkg.version

export const ID_PREFIXES = {
  user: 'usr',
  session: 'sess',
  issuer: 'iss',
  dnsProvider: 'dns',
  certificate: 'cert',
  version: 'ver',
  host: 'host',
  token: 'tok',
  grant: 'grt',
  pullEvent: 'evt',
  auditLog: 'log',
  renewalJob: 'job',
} as const

export type IdKind = keyof typeof ID_PREFIXES

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

export function createId(kind: IdKind, length = 14): string {
  if (!Number.isInteger(length) || length < 1 || length > 128) {
    throw new RangeError('createId length must be an integer between 1 and 128')
  }
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let body = ''
  for (let i = 0; i < length; i++) {
    body += ALPHABET[bytes[i]! % ALPHABET.length]
  }
  return `${ID_PREFIXES[kind]}_${body}`
}

export const TOKEN_PREFIXES = {
  enrollment: 'gft_enr_',
  host: 'gft_hst_',
  api: 'gft_api_',
} as const

export type TokenType = keyof typeof TOKEN_PREFIXES

export const SESSION_COOKIE_NAME = 'graft_sid'
export const LOCALE_COOKIE_NAME = 'graft_locale'

export const DEFAULT_RENEWAL_FRACTION = 1 / 3
export const EXPIRING_FRACTION = 0.25
export const DEFAULT_CHECKIN_INTERVAL_SECONDS = 300
export const SILENT_MULTIPLIER = 3
export const ENROLLMENT_TOKEN_TTL_SECONDS = 15 * 60
