import type { TokenKind } from '@graft/contract'
import { ENROLLMENT_TOKEN_TTL_SECONDS, TOKEN_PREFIXES } from '@graft/contract'
import { randomTokenBytes, sha256Hex } from './crypto'

export type TokenType = TokenKind

export function generateToken(type: TokenType): string {
  return TOKEN_PREFIXES[type] + randomTokenBytes(32)
}

export function hashToken(token: string): string {
  return sha256Hex(token)
}

export function tokenTypeFromPrefix(prefix: string): TokenType {
  if (prefix === TOKEN_PREFIXES.host)
    return 'host'
  if (prefix === TOKEN_PREFIXES.api)
    return 'api'
  if (prefix === TOKEN_PREFIXES.enrollment)
    return 'enrollment'
  throw new Error(`Unknown token prefix: ${prefix}`)
}

/** Default TTL for a newly created token of the given type (null = never expires). */
export function defaultTokenTtlSeconds(type: TokenType): number | null {
  if (type === 'enrollment')
    return ENROLLMENT_TOKEN_TTL_SECONDS
  return null
}
