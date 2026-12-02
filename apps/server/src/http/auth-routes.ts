import type { AppContext } from '../context'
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

/** Failed logins allowed before the identifier is locked out. */
export const LOGIN_FAILURE_LIMIT = 5
/** How long a locked identifier must wait, in seconds. */
export const LOGIN_LOCKOUT_SECONDS = 60

interface LoginAttempt {
  failures: number
  lockedUntil: number
}

const loginAttempts = new WeakMap<AppContext, Map<string, LoginAttempt>>()

function attemptsFor(ctx: AppContext): Map<string, LoginAttempt> {
  let attempts = loginAttempts.get(ctx)
  if (!attempts) {
    attempts = new Map()
    loginAttempts.set(ctx, attempts)
  }
  return attempts
}

function rejectIfLoginLocked(ctx: AppContext, identifier: string): void {
  const attempt = attemptsFor(ctx).get(identifier)
  if (!attempt || attempt.lockedUntil <= Date.now())
    return
  const retryAfter = Math.max(1, Math.ceil((attempt.lockedUntil - Date.now()) / 1000))
  throw tooManyRequests(retryAfter, 'Too many login attempts')
}

function recordLoginFailure(ctx: AppContext, identifier: string): never {
  const attempts = attemptsFor(ctx)
  const now = Date.now()
  const previous = attempts.get(identifier)
  const expired = !previous || (previous.lockedUntil > 0 && previous.lockedUntil <= now)
  const failures = (expired ? 0 : previous.failures) + 1
  if (failures >= LOGIN_FAILURE_LIMIT) {
    attempts.set(identifier, {
      failures,
      lockedUntil: now + LOGIN_LOCKOUT_SECONDS * 1000,
    })
    throw tooManyRequests(LOGIN_LOCKOUT_SECONDS, 'Too many login attempts')
  }
  attempts.set(identifier, { failures, lockedUntil: 0 })
  throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials')
}

function clearLoginFailures(ctx: AppContext, identifier: string): void {
  attemptsFor(ctx).delete(identifier)
}

export function authRoutes(ctx: AppContext): Hono {
  const app = new Hono()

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
    rejectIfLoginLocked(ctx, body.identifier)
    const row = usersRepo.findByIdentifier(ctx.db, body.identifier)
    if (!row || row.disabled === 1)
      recordLoginFailure(ctx, body.identifier)
    const ok = await Bun.password.verify(body.password, row.password_hash)
    if (!ok)
      recordLoginFailure(ctx, body.identifier)
    clearLoginFailures(ctx, body.identifier)
    createSession(ctx, c, row.id)
    audit(ctx, {
      actorType: 'user',
      actorId: row.id,
      actorName: row.username,
      event: 'auth.login',
      sourceIp: c.req.header('x-forwarded-for') ?? null,
    })
    return c.json({
      user: mapUser(row),
    })
  })

  app.post('/logout', (c) => {
    clearSession(ctx, c)
    return c.json({ ok: true })
  })

  return app
}
