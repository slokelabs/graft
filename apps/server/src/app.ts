import type { Database } from 'bun:sqlite'
import type { CreateServerOptions } from './config'
import type { AppContext } from './context'
import type { Scheduler } from './services'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createId } from '@graft/contract'
import { Hono } from 'hono'
import { resolveConfig } from './config'
import { randomTokenBytes } from './crypto'
import { openDatabase } from './db'
import { adminRoutes } from './http/admin-routes'
import { agentRoutes } from './http/agent-routes'
import { authRoutes } from './http/auth-routes'
import { ApiError } from './http/errors'
import { publicRoutes } from './http/public-routes'
import { registerEmbeddedWebRoutes, registerWebRoutes } from './http/web-routes'
import { renewalRepo, settingsRepo, usersRepo } from './repo'
import { createAgentSseHub, createHttp01Store, createScheduler, createSseHub } from './services'

export type { EmbeddedWebAssets } from './http/web-routes'

export interface GraftServer {
  app: Hono
  ctx: AppContext
  db: Database
  scheduler: Scheduler
  stop: () => void
}

/** Create the admin user + public URL from env vars if no users exist yet. */
async function bootstrapAdmin(ctx: AppContext): Promise<void> {
  const { adminUser, adminEmail, adminPassword, publicUrl } = ctx.config.bootstrapped
  if (publicUrl) {
    settingsRepo.update(ctx.db, { publicUrl })
  }
  if (usersRepo.count(ctx.db) > 0)
    return
  if (adminUser && adminEmail && adminPassword) {
    const passwordHash = await Bun.password.hash(adminPassword, { algorithm: 'argon2id' })
    usersRepo.create(ctx.db, {
      id: createId('user'),
      username: adminUser,
      email: adminEmail,
      passwordHash,
      role: 'admin',
    })
  }
}

export function buildApp(ctx: AppContext): Hono {
  const app = new Hono()

  app.route('/', publicRoutes(ctx))
  app.route('/api/v1/auth', authRoutes(ctx))
  app.route('/api/v1/admin', adminRoutes(ctx))
  app.route('/api/v1/agent', agentRoutes(ctx))

  const { webDisabled, webDir, embeddedWebAssets } = ctx.config
  if (!webDisabled) {
    // A built UI on disk takes precedence over the embedded copy.
    if (webDir && existsSync(resolve(webDir, 'index.html')))
      registerWebRoutes(app, webDir)
    else if (embeddedWebAssets?.has('/index.html'))
      registerEmbeddedWebRoutes(app, embeddedWebAssets)
  }

  app.notFound((c) => {
    return c.json({
      error: { code: 'NOT_FOUND', message: 'Route not found' },
    }, 404)
  })

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json(err.toBody(), err.status as 400, err.headers)
    }
    console.error('[graft] unhandled error:', err)
    return c.json({
      error: { code: 'INTERNAL', message: 'Internal server error' },
    }, 500)
  })

  return app
}

export async function createServer(options: CreateServerOptions = {}): Promise<GraftServer> {
  const config = resolveConfig(options)
  const db = openDatabase(config)
  renewalRepo.resetRunningOnStartup(db)

  const http01Store = createHttp01Store()
  const sse = createSseHub()
  const agentSse = createAgentSseHub()
  const instanceId = `srv_${randomTokenBytes(12)}`

  const ctx: AppContext = {
    db,
    config,
    instanceId,
    inFlightRenewalJobIds: new Set(),
    startedAt: Date.now(),
    http01Store,
    sse,
    agentSse,
  }

  await bootstrapAdmin(ctx)
  const app = buildApp(ctx)
  const scheduler = createScheduler(ctx)
  if (config.startScheduler) {
    scheduler.start()
  }

  return {
    app,
    ctx,
    db,
    scheduler,
    stop() {
      scheduler.stop()
      db.close()
    },
  }
}
