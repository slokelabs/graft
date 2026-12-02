import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml'
import { z } from 'zod'
import { isValidDuration } from './duration'

function isWindows(): boolean {
  return process.platform === 'win32'
}

function getWindowsLocalAppData(): string {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
}

export const SYSTEM_CONFIG_PATH = isWindows()
  ? path.join(process.env.ProgramData || 'C:\\ProgramData', 'graft', 'graft.toml')
  : '/etc/graft/graft.toml'

export function isRootUser(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0
}

export function expandHome(filePath: string): string {
  if (filePath === '~') {
    return os.homedir()
  }
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2))
  }
  return filePath
}

export function getUserConfigPath(): string {
  if (isWindows()) {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'graft', 'config.toml')
  }
  return path.join(os.homedir(), '.config', 'graft', 'config.toml')
}

export function getDefaultDataDir(): string {
  if (isWindows()) {
    return path.join(getWindowsLocalAppData(), 'graft', 'data')
  }
  return isRootUser()
    ? '/var/lib/graft'
    : path.join(os.homedir(), '.local', 'share', 'graft')
}

export function getDefaultCertDir(): string {
  if (isWindows()) {
    return path.join(getWindowsLocalAppData(), 'graft', 'certs')
  }
  return isRootUser()
    ? '/etc/graft/certs'
    : path.join(os.homedir(), '.local', 'share', 'graft', 'certs')
}

const STDIN_CONFIG_PATH = '-'

/** True when the config path means "read TOML from stdin". */
export function isStdinConfigPath(p?: string): boolean {
  return p?.trim() === STDIN_CONFIG_PATH
}

/** Returns an environment variable, treating blank values as unset. */
function envValue(name: string): string | undefined {
  const value = process.env[name]?.trim()
  return value || undefined
}

/** The config path chosen by --config or $GRAFT_CONFIG, if either is set. */
function requestedConfigPath(explicitPath?: string): string | undefined {
  return explicitPath?.trim() || envValue('GRAFT_CONFIG')
}

function normalizeConfigPath(configPath: string): string {
  return isStdinConfigPath(configPath)
    ? STDIN_CONFIG_PATH
    : path.resolve(expandHome(configPath))
}

/**
 * Resolves the config file path for reading:
 * 1. --config <path>
 * 2. $GRAFT_CONFIG
 * 3. /etc/graft/graft.toml (if it exists)
 * 4. ~/.config/graft/config.toml
 *
 * "-" (from either of the first two) is returned as is and means stdin.
 */
export function resolveConfigPath(explicitPath?: string): string {
  const requested = requestedConfigPath(explicitPath)
  if (requested) {
    return normalizeConfigPath(requested)
  }
  if (existsSync(SYSTEM_CONFIG_PATH)) {
    return SYSTEM_CONFIG_PATH
  }
  return getUserConfigPath()
}

/**
 * Resolves the config file path for writing (enroll, register, config init):
 * 1. --config <path>
 * 2. $GRAFT_CONFIG
 * 3. /etc/graft/graft.toml (if running as root)
 * 4. ~/.config/graft/config.toml
 */
export function resolveWriteConfigPath(explicitPath?: string): string {
  const requested = requestedConfigPath(explicitPath)
  if (isStdinConfigPath(requested)) {
    throw new Error('Cannot write configuration to stdin ("-"). Pass a file path with --config <path>.')
  }
  if (requested) {
    return normalizeConfigPath(requested)
  }
  if (isRootUser()) {
    return SYSTEM_CONFIG_PATH
  }
  return getUserConfigPath()
}

const OctalModeSchema = z
  .string()
  .regex(/^0?[0-7]{3}$/, 'Expected an octal file mode like "0600" or "0644"')

const DurationStringSchema = z
  .string()
  .refine(isValidDuration, 'Expected a positive duration string like "30s", "5m", or "1h"')

const GroupSchema = z
  .union([
    z.string().trim().min(1),
    z.number().int().nonnegative(),
  ])
  .transform(String)

/**
 * A local deployment rule. Paths, permissions, and reload commands are owned
 * entirely by this host; the server never supplies them.
 */
export const CertificateOverrideSchema = z
  .object({
    id: z.string().min(1).optional(),
    domain: z.string().trim().min(1).optional(),
    install_path: z.string().min(1).optional(),
    cert_file: z.string().min(1).optional(),
    key_file: z.string().min(1).optional(),
    chain_file: z.string().min(1).optional(),
    fullchain_file: z.string().min(1).optional(),
    group: GroupSchema.optional(),
    private_key_mode: OctalModeSchema.optional(),
    cert_mode: OctalModeSchema.optional(),
    reload_hooks: z.array(z.string().min(1)).optional(),
  })
  .refine(rule => Boolean(rule.id || rule.domain), {
    message: 'Each [[certificates]] entry needs "id" or "domain"',
    path: ['id'],
  })
export type CertificateOverride = z.infer<typeof CertificateOverrideSchema>

export const ConfigDefaultsSchema = z.object({
  cert_dir: z.string().min(1).default(() => getDefaultCertDir()),
  private_key_mode: OctalModeSchema.default('0600'),
  cert_mode: OctalModeSchema.default('0644'),
  group: GroupSchema.optional(),
})
export type ConfigDefaults = z.infer<typeof ConfigDefaultsSchema>

export const GraftConfigSchema = z
  .object({
    server_url: z.string().url(),
    token: z.string().min(1).optional(),
    token_file: z.string().min(1).optional(),
    host_id: z.string().min(1).optional(),
    host_name: z.string().min(1).optional(),
    data_dir: z.string().min(1).default(() => getDefaultDataDir()),
    poll_interval: DurationStringSchema.default('5m'),
    reload_timeout: DurationStringSchema.default('60s'),
    defaults: ConfigDefaultsSchema.prefault({}),
    certificates: z.array(CertificateOverrideSchema).optional(),
  })
  .refine(cfg => Boolean(cfg.token || cfg.token_file), {
    message: 'Either "token" or "token_file" must be specified',
    path: ['token'],
  })

export type GraftConfig = z.infer<typeof GraftConfigSchema>

export interface LoadedConfig {
  /** "-" for stdin; null when built from flags and environment only. */
  path: string | null
  config: GraftConfig
  /** Whether the loaded document itself, before overrides, holds an inline token. */
  fileHasToken?: boolean
}

/** Flags shared by the commands that read the configuration. */
export interface CliConfigOverrides {
  config?: string
  server?: string
  token?: string
  tokenFile?: string
  dataDir?: string
  certDir?: string
  reloadTimeout?: string
}

export function parseConfigToml(raw: string): GraftConfig {
  const parsed = parseToml(raw)
  return GraftConfigSchema.parse(parsed)
}

function readStdinText(): string {
  // Use fd 0 directly instead of `Bun.stdin.text()`: on Windows compiled
  // binaries, `Bun.stdin.text()` can exit the event loop before the pipe
  // resolves. Also strip a leading UTF-8 BOM that PowerShell pipelines may add.
  return readFileSync(0, 'utf8').replace(/^\uFEFF/, '')
}

/**
 * Loads the config file, or reads TOML from stdin when the path is "-".
 * Stdin can only be consumed once per process; reuse the returned value.
 */
export async function loadConfig(
  explicitPath?: string,
  stdinText?: string,
): Promise<LoadedConfig & { path: string }> {
  const configPath = resolveConfigPath(explicitPath)
  let raw: string
  if (isStdinConfigPath(configPath)) {
    raw = stdinText ?? readStdinText()
    if (!raw.trim()) {
      throw new Error('No configuration received on stdin; pipe a TOML document when using "--config -"')
    }
  }
  else {
    try {
      raw = await readFile(configPath, 'utf8')
    }
    catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        throw new Error(
          `Config file not found at ${configPath}. Run "graft enroll" or "graft config init" first.`,
        )
      }
      throw err
    }
  }

  const config = parseConfigToml(raw)
  return { path: configPath, config }
}

function resolveTokenFilePath(tokenFile: string): string {
  // A blank value is left alone so that schema validation rejects it.
  return tokenFile.trim()
    ? path.resolve(expandHome(tokenFile.trim()))
    : ''
}

/** Applies explicitly passed CLI flags on top of a loaded config. */
function applyOverrides(config: GraftConfig, opts: CliConfigOverrides): GraftConfig {
  const next: Record<string, unknown> = { ...config }
  if (opts.server !== undefined) {
    next.server_url = opts.server
  }
  // Either auth flag replaces both file settings, so the flag always wins.
  if (opts.token !== undefined || opts.tokenFile !== undefined) {
    next.token = opts.token
    next.token_file = opts.tokenFile === undefined
      ? undefined
      : resolveTokenFilePath(opts.tokenFile)
  }
  if (opts.dataDir !== undefined) {
    next.data_dir = opts.dataDir
  }
  if (opts.reloadTimeout !== undefined) {
    next.reload_timeout = opts.reloadTimeout
  }
  if (opts.certDir !== undefined) {
    next.defaults = { ...config.defaults, cert_dir: opts.certDir }
  }
  return GraftConfigSchema.parse(next)
}

/**
 * Builds a config from flags and environment variables alone, or returns null
 * when the server URL or the credentials are missing.
 */
function buildStandaloneConfig(opts: CliConfigOverrides): GraftConfig | null {
  const server = opts.server ?? envValue('GRAFT_SERVER')
  // Credentials passed as flags take precedence over both environment variables.
  const fromFlags = opts.token !== undefined || opts.tokenFile !== undefined
  const token = fromFlags
    ? opts.token
    : envValue('GRAFT_TOKEN')
  const tokenFile = fromFlags
    ? opts.tokenFile
    : envValue('GRAFT_TOKEN_FILE')
  if (server === undefined || (token === undefined && tokenFile === undefined)) {
    return null
  }
  return GraftConfigSchema.parse({
    server_url: server,
    token,
    token_file: tokenFile === undefined
      ? undefined
      : resolveTokenFilePath(tokenFile),
    data_dir: opts.dataDir,
    reload_timeout: opts.reloadTimeout,
    defaults: { cert_dir: opts.certDir },
  })
}

/**
 * Loads the effective configuration of a command:
 * - with --config or $GRAFT_CONFIG, that document plus any CLI flags;
 * - otherwise, a standalone config when a server and credentials are given as
 *   flags or GRAFT_SERVER / GRAFT_TOKEN / GRAFT_TOKEN_FILE;
 * - otherwise, the default config file plus any CLI flags.
 */
export async function loadConfigWithOverrides(
  opts: CliConfigOverrides = {},
  stdinText?: string,
): Promise<LoadedConfig> {
  if (!requestedConfigPath(opts.config)) {
    const standalone = buildStandaloneConfig(opts)
    if (standalone) {
      return { path: null, config: standalone, fileHasToken: false }
    }
  }
  const loaded = await loadConfig(opts.config, stdinText)
  return {
    path: loaded.path,
    config: applyOverrides(loaded.config, opts),
    fileHasToken: Boolean(loaded.config.token),
  }
}

export async function resolveAuthToken(config: GraftConfig): Promise<string> {
  if (config.token && config.token.trim().length > 0) {
    return config.token.trim()
  }
  if (config.token_file) {
    const tokenPath = path.resolve(expandHome(config.token_file))
    let content: string
    try {
      content = await readFile(tokenPath, 'utf8')
    }
    catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        throw new Error(`Token file not found at ${tokenPath}`)
      }
      throw err
    }
    const token = content.trim()
    if (!token) {
      throw new Error(`Token file ${tokenPath} is empty`)
    }
    return token
  }
  throw new Error('No authentication token configured (set "token" or "token_file")')
}

function withoutUndefined(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined))
}

function cleanForToml(config: GraftConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {
    server_url: config.server_url,
  }
  if (config.token !== undefined)
    out.token = config.token
  if (config.token_file !== undefined)
    out.token_file = config.token_file
  if (config.host_id !== undefined)
    out.host_id = config.host_id
  if (config.host_name !== undefined)
    out.host_name = config.host_name
  out.data_dir = config.data_dir
  out.poll_interval = config.poll_interval
  out.reload_timeout = config.reload_timeout
  out.defaults = withoutUndefined(config.defaults)
  if (config.certificates && config.certificates.length > 0) {
    out.certificates = config.certificates.map(withoutUndefined)
  }
  return out
}

export function serializeConfig(config: GraftConfig): string {
  const validated = GraftConfigSchema.parse(config)
  return `${stringifyToml(cleanForToml(validated)).trimEnd()}\n`
}

export function redactToken(token: string): string {
  const prefixes = ['gft_hst_', 'gft_enr_', 'gft_api_']
  for (const prefix of prefixes) {
    if (token.startsWith(prefix)) {
      const suffix = token.length > prefix.length + 4
        ? token.slice(-4)
        : ''
      return suffix
        ? `${prefix}****${suffix}`
        : `${prefix}****`
    }
  }
  if (token.length <= 6) {
    return '****'
  }
  return `${token.slice(0, 3)}****${token.slice(-3)}`
}

export function serializeRedactedConfig(config: GraftConfig): string {
  const obj = cleanForToml(config)
  if (typeof obj.token === 'string') {
    obj.token = redactToken(obj.token)
  }
  return `${stringifyToml(obj).trimEnd()}\n`
}

/**
 * Saves config atomically with mode 0600, creating parent directories if needed.
 * Windows does not enforce POSIX mode bits, so chmod is skipped there.
 */
export async function saveConfig(configPath: string, config: GraftConfig): Promise<void> {
  const resolved = path.resolve(expandHome(configPath))
  const dir = path.dirname(resolved)
  await mkdir(dir, { recursive: true })

  const toml = serializeConfig(config)
  const tmpName = `.${path.basename(resolved)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  const tmpPath = path.join(dir, tmpName)

  try {
    await writeFile(tmpPath, toml, { encoding: 'utf8', mode: 0o600 })
    if (!isWindows()) {
      await chmod(tmpPath, 0o600)
    }
    await rename(tmpPath, resolved)
    if (!isWindows()) {
      await chmod(resolved, 0o600)
    }
  }
  catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

export async function getFileMode(filePath: string): Promise<number> {
  const info = await stat(filePath)
  return info.mode & 0o777
}

export function parseOctalMode(modeStr: string): number {
  const trimmed = modeStr.trim()
  // parseInt("0999", 8) stops at the first non-octal digit and returns 0.
  // Require the whole string to be an octal mode so invalid values cannot
  // collapse into a silent, overly permissive (or empty) mode.
  if (!/^0?[0-7]{3}$/.test(trimmed)) {
    throw new Error(`Invalid file mode "${modeStr}"`)
  }
  const parsed = Number.parseInt(trimmed, 8)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0o777) {
    throw new Error(`Invalid file mode "${modeStr}"`)
  }
  return parsed
}

export function normalizeServerUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}
