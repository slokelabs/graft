import type { User } from '@graft/contract'
import type { Context, MiddlewareHandler } from 'hono'
import type { AppContext } from '../context'
import { SESSION_COOKIE_NAME } from '@graft/contract'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { randomTokenBytes, sha256Hex } from '../crypto'
import { sessionsRepo, settingsRepo, tokensRepo, usersRepo } from '../repo'
import { forbidden, unauthorized } from './errors'

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type Principal
  = | { kind: 'user', user: User, sessionId: string | null }
    | { kind: 'api', tokenId: string, label: string | null, scope: string }

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

const PRINCIPAL_KEY = 'graft.principal'

export function setPrincipal(c: Context, principal: Principal): void {
  c.set(PRINCIPAL_KEY, principal)
}

export function getPrincipal(c: Context): Principal | null {
  return (c.get(PRINCIPAL_KEY) as Principal | undefined) ?? null
}

function readBearerToken(c: Context): string | null {
  const header = c.req.header('authorization')
  if (!header)
    return null
  const m = /^Bearer[ \t]+(\S.*)$/i.exec(header.trim())
  return m
    ? m[1]!.trim()
    : null
}

export { readBearerToken }

/**
 * Resolve the authenticated principal from either the `graft_sid` session
 * cookie or an `Authorization: Bearer gft_api_...` admin API token.
 */
export function resolvePrincipal(ctx: AppContext, c: Context): Principal | null {
  const cookie = getCookie(c, SESSION_COOKIE_NAME)
  if (cookie) {
    const session = sessionsRepo.findByTokenHash(ctx.db, sha256Hex(cookie))
    if (session && session.expires_at > Date.now()) {
      const row = usersRepo.findById(ctx.db, session.user_id)
      if (row && row.disabled !== 1) {
        const user: User = {
          id: row.id,
          username: row.username,
          email: row.email,
          role: row.role,
          createdAt: row.created_at,
          disabled: row.disabled === 1,
        }
        return { kind: 'user', user, sessionId: session.id }
      }
    }
    return null
  }

  const bearer = readBearerToken(c)
  if (bearer && bearer.startsWith('gft_api_')) {
    const token = tokensRepo.findByHash(ctx.db, sha256Hex(bearer))
    if (
      token
      && token.type === 'api'
      && token.revoked_at === null
      && (token.expires_at === null || token.expires_at > Date.now())
    ) {
      tokensRepo.touchUsed(ctx.db, token.id, Date.now())
      return {
        kind: 'api',
        tokenId: token.id,
        label: token.label,
        scope: token.scope,
      }
    }
  }
  return null
}

function isReadOnlyPrincipal(principal: Principal): boolean {
  if (principal.kind === 'user')
    return principal.user.role === 'viewer'
  return principal.scope === 'viewer'
}

/** Require an authenticated admin principal (session cookie or API token). */
export function requireAdmin(ctx: AppContext): MiddlewareHandler {
  return async (c, next) => {
    const principal = resolvePrincipal(ctx, c)
    if (!principal)
      throw unauthorized()
    setPrincipal(c, principal)
    if (!READ_ONLY_METHODS.has(c.req.method) && isReadOnlyPrincipal(principal))
      throw forbidden('Read-only credentials cannot modify resources')
    await next()
  }
}

function secureSessionCookie(ctx: AppContext, c: Context): boolean {
  const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  const { protocol, hostname } = new URL(c.req.url)
  return forwardedProto === 'https'
    || protocol === 'https:'
    || (hostname !== 'localhost' && hostname !== '127.0.0.1' && settingsRepo.get(ctx.db).publicUrl.startsWith('https://'))
}

export function createSession(ctx: AppContext, c: Context, userId: string): void {
  const token = randomTokenBytes(32)
  sessionsRepo.create(ctx.db, {
    id: `sess_${randomTokenBytes(12)}`,
    tokenHash: sha256Hex(token),
    userId,
    expiresAt: Date.now() + SESSION_TTL_MS,
    ip: c.req.header('x-forwarded-for') ?? null,
    userAgent: c.req.header('user-agent') ?? null,
  })
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: secureSessionCookie(ctx, c),
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  })
}

export function clearSession(ctx: AppContext, c: Context): void {
  const cookie = getCookie(c, SESSION_COOKIE_NAME)
  if (cookie) {
    sessionsRepo.deleteByTokenHash(ctx.db, sha256Hex(cookie))
  }
  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: '/',
    secure: secureSessionCookie(ctx, c),
  })
}

/** Actor name for audit entries derived from the current principal. */
export function principalActor(p: Principal | null): { actorType: 'user' | 'system', actorId: string | null, actorName: string } {
  if (p?.kind === 'user') {
    return { actorType: 'user', actorId: p.user.id, actorName: p.user.username }
  }
  if (p?.kind === 'api') {
    return { actorType: 'user', actorId: null, actorName: p.label ?? 'api' }
  }
  return { actorType: 'system', actorId: null, actorName: 'system' }
}
