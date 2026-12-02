import type { EmbeddedWebAssets } from './http/web-routes'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { randomHexBytes } from './crypto'

export interface CreateServerOptions {
  dbPath?: string
  dataDir?: string
  masterKey?: string
  startScheduler?: boolean
  webDir?: string | null
  embeddedWebAssets?: EmbeddedWebAssets | null
}

export interface ResolvedConfig {
  dataDir: string
  dbPath: string
  masterKey: Uint8Array
  masterKeySource: 'env' | 'file'
  startScheduler: boolean
  webDir: string | null
  webDisabled: boolean
  embeddedWebAssets: EmbeddedWebAssets | null
  bootstrapped: {
    adminUser: string | null
    adminEmail: string | null
    adminPassword: string | null
    publicUrl: string | null
  }
}

function decodeMasterKey(input: string): Uint8Array | null {
  const trimmed = input.trim()
  if (!trimmed)
    return null
  // 64-char hex -> 32 bytes
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return new Uint8Array(Buffer.from(trimmed, 'hex'))
  }
  // base64 -> must decode to exactly 32 bytes
  const decoded = Buffer.from(trimmed, 'base64')
  if (decoded.length === 32) {
    return new Uint8Array(decoded)
  }
  return null
}

function ensureMasterKey(dataDir: string, envKey: string | undefined, optionKey?: string) {
  if (optionKey) {
    const key = decodeMasterKey(optionKey)
    if (!key) {
      throw new Error(
        'Invalid masterKey option: expected 64-char hex or base64 encoding of 32 bytes',
      )
    }
    return { masterKey: key, masterKeySource: 'env' as const }
  }
  if (envKey) {
    const key = decodeMasterKey(envKey)
    if (!key) {
      throw new Error(
        'Invalid GRAFT_MASTER_KEY: expected 64-char hex or base64 encoding of 32 bytes',
      )
    }
    return { masterKey: key, masterKeySource: 'env' as const }
  }
  mkdirSync(dataDir, { recursive: true })
  const keyPath = resolve(dataDir, 'master.key')
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath, 'utf8').trim()
    const key = decodeMasterKey(raw)
    if (!key) {
      throw new Error(`Invalid master key file at ${keyPath}`)
    }
    return { masterKey: key, masterKeySource: 'file' as const }
  }
  const key = new Uint8Array(Buffer.from(randomHexBytes(32), 'hex'))
  writeFileSync(keyPath, `${Buffer.from(key).toString('hex')}\n`, { mode: 0o600 })
  if (process.platform !== 'win32')
    chmodSync(keyPath, 0o600)
  return { masterKey: key, masterKeySource: 'file' as const }
}

/** True when the web UI was explicitly turned off by option or environment. */
function isWebDisabled(options: CreateServerOptions): boolean {
  if (options.webDir === null)
    return true
  const envDir = process.env.GRAFT_WEB_DIR
  return envDir !== undefined && ['', 'none', 'false', '0'].includes(envDir.trim())
}

/** Resolve the on-disk directory containing the built web UI, if any. */
function resolveWebDir(options: CreateServerOptions): string | null {
  if (typeof options.webDir === 'string')
    return resolve(options.webDir)

  const envDir = process.env.GRAFT_WEB_DIR
  if (envDir !== undefined)
    return resolve(envDir)

  const candidates = [
    resolve(dirname(Bun.main), '../share/graft-server/web'),
    resolve(dirname(Bun.main), 'web'),
    resolve(import.meta.dir, '../../web/dist'),
  ]
  for (const candidate of candidates) {
    if (existsSync(resolve(candidate, 'index.html')))
      return candidate
  }
  return null
}

export function resolveConfig(options: CreateServerOptions = {}): ResolvedConfig {
  const dataDir = resolve(options.dataDir ?? process.env.GRAFT_DATA_DIR ?? './data')
  const rawDbPath = options.dbPath ?? process.env.GRAFT_DB_PATH ?? resolve(dataDir, 'graft.db')
  const dbPath = rawDbPath === ':memory:'
    ? ':memory:'
    : resolve(rawDbPath)
  mkdirSync(dataDir, { recursive: true })
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true })
  }

  const { masterKey, masterKeySource } = ensureMasterKey(
    dataDir,
    process.env.GRAFT_MASTER_KEY,
    options.masterKey,
  )

  const webDisabled = isWebDisabled(options)

  return {
    dataDir,
    dbPath,
    masterKey,
    masterKeySource,
    startScheduler: options.startScheduler ?? true,
    webDir: webDisabled
      ? null
      : resolveWebDir(options),
    webDisabled,
    embeddedWebAssets: webDisabled
      ? null
      : options.embeddedWebAssets ?? null,
    bootstrapped: {
      adminUser: process.env.GRAFT_ADMIN_USER ?? null,
      adminEmail: process.env.GRAFT_ADMIN_EMAIL ?? null,
      adminPassword: process.env.GRAFT_ADMIN_PASSWORD ?? null,
      publicUrl: process.env.GRAFT_PUBLIC_URL ?? null,
    },
  }
}
