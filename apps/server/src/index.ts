import type { CreateServerOptions } from './config'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from './app'

/**
 * Create the server and start listening. Exported so a compiled release wrapper
 * can pass options such as `embeddedWebAssets`.
 */
export async function startServer(options: CreateServerOptions = {}): Promise<void> {
  const port = Number(process.env.PORT ?? 4000)
  const server = await createServer(options)

  const httpServer = Bun.serve({
    fetch: server.app.fetch,
    port,
    hostname: process.env.HOST ?? '0.0.0.0',
    // SSE streams (/api/v1/{admin,agent}/events) and ACME DNS-01 issuance
    // regularly exceed Bun's 10s default idle timeout.
    idleTimeout: 0,
  })

  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown)
      return
    shuttingDown = true
    httpServer.stop()
    server.stop()
    process.exit(0)
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)

  const { webDisabled, webDir, embeddedWebAssets, dbPath } = server.ctx.config
  let webStatus = 'web: disabled'
  if (!webDisabled) {
    if (webDir && existsSync(resolve(webDir, 'index.html')))
      webStatus = `web: ${webDir}`
    else if (embeddedWebAssets?.has('/index.html'))
      webStatus = 'web: embedded'
  }
  console.log(`Graft server listening on http://localhost:${port} (db: ${dbPath}, ${webStatus})`)
}

if (import.meta.main) {
  startServer().catch((err) => {
    console.error('Failed to start Graft server:', err)
    process.exit(1)
  })
}
