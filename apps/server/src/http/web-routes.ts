import type { Hono } from 'hono'
import { statSync } from 'node:fs'
import { resolve, sep } from 'node:path'

const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable'
const SHORT_CACHE = 'public, max-age=3600'
const NO_CACHE = 'no-cache'
const HTML_TYPE = 'text/html; charset=utf-8'
const FALLBACK_TYPE = 'application/octet-stream'

const CONTENT_TYPES: Record<string, string> = {
  html: HTML_TYPE,
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  map: 'application/json; charset=utf-8',
}

/**
 * Built web UI held by the process itself, keyed by URL path (`/index.html`).
 * Values are readable file paths (including Bun's compiled virtual paths) or
 * raw file contents.
 */
export type EmbeddedWebAssets = ReadonlyMap<string, string | Uint8Array>

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  }
  catch {
    return false
  }
}

type DecodedPath
  = | { ok: true, path: string }
    | { ok: false, status: 400 | 404 }

/**
 * Decode a request path and reject NUL bytes, broken percent-encoding, and
 * `..` segments (including backslash forms such as `..\\file`).
 */
function interpretPath(rawPath: string): DecodedPath {
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  }
  catch {
    return { ok: false, status: 400 }
  }
  if (decoded.includes('\0'))
    return { ok: false, status: 400 }
  const path = decoded.replace(/\\/g, '/')
  if (path.split('/').includes('..'))
    return { ok: false, status: 404 }
  return { ok: true, path }
}

interface WebAsset {
  body: Blob | Uint8Array
  type: string
}

type AssetLookup = (path: string) => WebAsset | 'forbidden' | null

function fileAsset(filePath: string): WebAsset {
  const file = Bun.file(filePath)
  return { body: file, type: file.type || FALLBACK_TYPE }
}

function assetResponse(method: string, asset: WebAsset, cacheControl: string): Response {
  const headers: Record<string, string> = {
    'cache-control': cacheControl,
    'content-type': asset.type,
    'x-content-type-options': 'nosniff',
  }
  if (asset.type.startsWith('text/html')) {
    headers['x-frame-options'] = 'DENY'
    headers['referrer-policy'] = 'same-origin'
  }
  if (method === 'HEAD')
    return new Response(null, { headers })
  return new Response(asset.body as BodyInit, { headers })
}

/** Paths owned by the API, health, installer, and ACME routes. */
function isApplicationPath(path: string): boolean {
  return path === '/api'
    || path.startsWith('/api/')
    || path === '/health'
    || path === '/install.sh'
    || path === '/install.ps1'
    || path.startsWith('/.well-known/')
}

/**
 * Register the catch-all SPA handler on top of an asset source. Unknown API and
 * well-known paths always fall through so the JSON 404 handler stays
 * authoritative for non-UI traffic.
 */
function registerSpaRoutes(app: Hono, lookup: AssetLookup): void {
  app.all('*', (c, next) => {
    const method = c.req.method
    if (method !== 'GET' && method !== 'HEAD')
      return next()

    const interpreted = interpretPath(c.req.path)
    if (!interpreted.ok) {
      if (interpreted.status === 400) {
        return c.json({
          error: { code: 'BAD_REQUEST', message: 'Malformed URL path' },
        }, 400)
      }
      return c.notFound()
    }
    const path = interpreted.path

    if (isApplicationPath(path))
      return next()

    const asset = lookup(path)
    if (asset === 'forbidden')
      return c.notFound()

    if (asset) {
      let cacheControl = SHORT_CACHE
      if (path.startsWith('/assets/'))
        cacheControl = IMMUTABLE_CACHE
      else if (path === '/index.html')
        cacheControl = NO_CACHE
      return assetResponse(method, asset, cacheControl)
    }

    // Missing hashed assets must 404 rather than receive the SPA HTML shell.
    if (path.startsWith('/assets/'))
      return c.notFound()

    const index = lookup('/index.html')
    if (!index || index === 'forbidden')
      return c.notFound()

    return assetResponse(method, { body: index.body, type: HTML_TYPE }, NO_CACHE)
  })
}

/**
 * Serve the built SPA from `webDir` after all application routes have been
 * registered.
 */
export function registerWebRoutes(app: Hono, webDir: string): void {
  const root = resolve(webDir)

  registerSpaRoutes(app, (path) => {
    const resolved = resolve(root, path.slice(1))
    if (resolved !== root && !resolved.startsWith(root + sep))
      return 'forbidden'
    return isFile(resolved)
      ? fileAsset(resolved)
      : null
  })
}

/**
 * Serve the SPA from assets embedded in the process, e.g. a compiled standalone
 * binary. Only exact keys of `assets` are ever read.
 */
export function registerEmbeddedWebRoutes(app: Hono, assets: EmbeddedWebAssets): void {
  registerSpaRoutes(app, (path) => {
    const value = assets.get(path)
    if (value === undefined)
      return null
    if (typeof value === 'string')
      return fileAsset(value)
    const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    return { body: value, type: CONTENT_TYPES[extension] ?? FALLBACK_TYPE }
  })
}
