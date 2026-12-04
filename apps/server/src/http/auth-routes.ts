import type { AppContext } from '../context'
import { isIP } from 'node:net'
import {
  AuthStatusResponseSchema,
  createId,
  LoginRequestSchema,
  SetupRequestSchema,
} from '@graft/contract'
import { Hono } from 'hono'
import { mapUser, settingsRepo, usersRepo } from '../repo'
import { audit, createLocalCaIssuer } from '../services'
import { clearSession, createSession, resolvePrincipal } from './auth'
import { ApiError, conflict, tooManyRequests } from './errors'
import { parseBody } from './validate'

/** Login attempts allowed per client IP and identifier in one window. */
export const LOGIN_FAILURE_LIMIT = 5
/** Length of the attempt window in seconds. */
export const LOGIN_LOCKOUT_SECONDS = 60
const LOGIN_WINDOW_MS = LOGIN_LOCKOUT_SECONDS * 1000
const IDENTIFIER_FAILURE_LIMIT = 20
const MAX_LOGIN_BUCKETS = 10_000
const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

interface LoginBucket {
  count: number
  expiresAt: number
}

function loginRateLimited(expiresAt: number): ApiError {
  const retryAfter = Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000))
  return tooManyRequests(retryAfter, 'Too many login attempts')
}

export function authRoutes(ctx: AppContext): Hono {
  const app = new Hono()
  const loginAttempts = new Map<string, LoginBucket>()
  let nextPruneAt = 0

  function getBucket(key: string, now: number): LoginBucket {
    const bucket = loginAttempts.get(key)
    if (bucket && bucket.expiresAt > now)
      return bucket
    loginAttempts.delete(key)
    return { count: 0, expiresAt: now + LOGIN_WINDOW_MS }
  }

  app.get('/status', (c) => {
    const principal = resolvePrincipal(ctx, c)
    const needsSetup = usersRepo.count(ctx.db) === 0
    return c.json(
      AuthStatusResponseSchema.parse({
        needsSetup,
        authenticated: principal?.kind === 'user',
        user: principal?.kind === 'user'
          ? principal.user
          : null,
        publicUrl: settingsRepo.get(ctx.db).publicUrl,
      }),
    )
  })

  app.post('/setup', async (c) => {
    if (usersRepo.count(ctx.db) > 0) {
      throw conflict('SETUP_COMPLETE', 'Setup has already been completed')
    }
    const body = await parseBody(c, SetupRequestSchema)
    const passwordHash = await Bun.password.hash(body.password, { algorithm: 'argon2id' })
    const user = usersRepo.create(ctx.db, {
      id: createId('user'),
      username: body.username,
      email: body.email,
      passwordHash,
      role: 'admin',
    })
    settingsRepo.update(ctx.db, { publicUrl: body.publicUrl })

    let issuer = null
    if (body.createLocalCa) {
      issuer = await createLocalCaIssuer(ctx, { name: 'Graft Local CA', commonName: 'Graft Local CA' })
    }

    createSession(ctx, c, user.id)
    audit(ctx, {
      actorType: 'user',
      actorId: user.id,
      actorName: user.username,
      event: 'auth.setup',
      sourceIp: c.req.header('x-forwarded-for') ?? null,
    })
    return c.json({ user, issuer }, 201)
  })

  app.post('/login', async (c) => {
    const body = await parseBody(c, LoginRequestSchema)
    const server = c.env as Pick<Bun.Server<unknown>, 'requestIP'> | undefined
    const peerIp = server?.requestIP?.(c.req.raw)?.address ?? 'direct'
    let clientIp = peerIp
    if (LOOPBACK_PEERS.has(peerIp)) {
      // An appending reverse proxy puts its client address last.
      const forwarded = c.req.header('x-forwarded-for') ?? ''
      const address = forwarded.slice(forwarded.lastIndexOf(',') + 1).trim()
      if (address.length <= 45 && isIP(address))
        clientIp = address
    }
    const identifier = body.identifier.trim().toLowerCase().slice(0, 256)
    const clientKey = `ip:${clientIp}|${identifier}`
    const identifierKey = `identifier:${identifier}`
    const now = Date.now()
    if (now >= nextPruneAt) {
      for (const [key, bucket] of loginAttempts) {
        if (bucket.expiresAt <= now)
          loginAttempts.delete(key)
      }
      nextPruneAt = now + LOGIN_WINDOW_MS
    }

    const clientBucket = getBucket(clientKey, now)
    const identifierBucket = getBucket(identifierKey, now)
    const blockedUntil = Math.max(
      clientBucket.count >= LOGIN_FAILURE_LIMIT
        ? clientBucket.expiresAt
        : 0,
      identifierBucket.count >= IDENTIFIER_FAILURE_LIMIT
        ? identifierBucket.expiresAt
        : 0,
    )
    if (blockedUntil > now)
      throw loginRateLimited(blockedUntil)
    // Reserve before password verification yields to other login requests.
    const clientAttempt = ++clientBucket.count
    const identifierAttempt = ++identifierBucket.count
    loginAttempts.set(clientKey, clientBucket)
    loginAttempts.set(identifierKey, identifierBucket)
    while (loginAttempts.size > MAX_LOGIN_BUCKETS)
      loginAttempts.delete(loginAttempts.keys().next().value!)

    const row = usersRepo.findByIdentifier(ctx.db, body.identifier)
    const verified = row && row.disabled !== 1 && await Bun.password.verify(body.password, row.password_hash)
    const current = verified
      ? usersRepo.findById(ctx.db, row.id)
      : null
    if (!current || current.disabled === 1 || current.password_hash !== row?.password_hash) {
      const limitReachedUntil = Math.max(
        clientAttempt === LOGIN_FAILURE_LIMIT
          ? clientBucket.expiresAt
          : 0,
        identifierAttempt === IDENTIFIER_FAILURE_LIMIT
          ? identifierBucket.expiresAt
          : 0,
      )
      if (limitReachedUntil)
        throw loginRateLimited(limitReachedUntil)
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials')
    }
    if (loginAttempts.get(clientKey) === clientBucket)
      loginAttempts.delete(clientKey)
    if (--identifierBucket.count === 0 && loginAttempts.get(identifierKey) === identifierBucket)
      loginAttempts.delete(identifierKey)
    createSession(ctx, c, current.id)
    audit(ctx, {
      actorType: 'user',
      actorId: current.id,
      actorName: current.username,
      event: 'auth.login',
      sourceIp: peerIp === 'direct'
        ? null
        : clientIp,
    })
    return c.json({
      user: mapUser(current),
    })
  })

  app.post('/logout', (c) => {
    clearSession(ctx, c)
    return c.json({ ok: true })
  })

  return app
}
