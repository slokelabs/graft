import type { AgentBundleResponse } from '@graft/contract'
import type { InstalledFileChecksums } from './state'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chmod, chown, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseOctalMode } from './config'

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function normalizeChecksum(checksum: string): string {
  return checksum.trim().toLowerCase().replace(/^sha256:/, '')
}

export interface ChecksumVerificationResult {
  ok: boolean
  mismatches: string[]
}

const BUNDLE_FILE_KEYS = [
  'certificate',
  'chain',
  'fullchain',
  'privateKey',
] as const

export function verifyBundleChecksums(bundle: AgentBundleResponse): ChecksumVerificationResult {
  const mismatches: string[] = []
  for (const key of BUNDLE_FILE_KEYS) {
    const actual = sha256Hex(bundle.files[key])
    const expected = normalizeChecksum(bundle.checksums[key])
    if (actual !== expected) {
      mismatches.push(`${key} (expected ${expected}, got ${actual})`)
    }
  }
  return {
    ok: mismatches.length === 0,
    mismatches,
  }
}

export function sanitizeCommonName(commonName: string): string {
  const cleaned = commonName
    .trim()
    .replace(/^\*\./, '_wildcard_.')
    .replace(/[^\w.-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[-.]+/, '')
  return cleaned || 'certificate'
}

function parseGroupLine(line: string, group: string): number | null {
  const fields = line.split(':')
  if (fields[0] !== group || !/^\d+$/.test(fields[2] ?? '')) {
    return null
  }
  return Number.parseInt(fields[2]!, 10)
}

/**
 * Resolves a group name or numeric GID. Names are looked up in /etc/group first
 * and then through getent, which also covers NSS, LDAP, and systemd-homed.
 * POSIX only; callers skip group handling on Windows.
 */
export function resolveGroupId(group: string): number {
  const name = group.trim()
  if (/^\d+$/.test(name)) {
    return Number.parseInt(name, 10)
  }

  try {
    for (const line of readFileSync('/etc/group', 'utf8').split('\n')) {
      const gid = parseGroupLine(line, name)
      if (gid !== null) {
        return gid
      }
    }
  }
  catch {
    // /etc/group is unreadable; try getent.
  }

  try {
    const res = Bun.spawnSync(['getent', 'group', name])
    if (res.exitCode === 0) {
      const gid = parseGroupLine(res.stdout.toString().split('\n')[0] ?? '', name)
      if (gid !== null) {
        return gid
      }
    }
  }
  catch {
    // getent is not available on this system.
  }

  throw new Error(`Group "${group}" not found (checked /etc/group and getent)`)
}

/**
 * Atomically writes a file via a temp file in the same directory, chown, chmod,
 * and rename, so the target never exists with the wrong group or mode.
 */
export async function atomicWriteFile(
  targetPath: string,
  content: string,
  mode: number,
  options: { gid?: number } = {},
): Promise<void> {
  const dir = path.dirname(targetPath)
  await mkdir(dir, { recursive: true })

  const tmpName = `.${path.basename(targetPath)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  const tmpPath = path.join(dir, tmpName)
  // Windows does not enforce POSIX mode bits or groups.
  const posix = process.platform !== 'win32'
  const gid = posix ? options.gid : undefined

  try {
    // With a target group, stay owner-only until chown has happened so the
    // process's own group never gets access.
    await writeFile(tmpPath, content, {
      encoding: 'utf8',
      mode: gid === undefined
        ? mode
        : 0o600,
    })
    if (gid !== undefined) {
      await chown(tmpPath, -1, gid)
    }
    if (posix) {
      await chmod(tmpPath, mode)
    }
    await rename(tmpPath, targetPath)
  }
  catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

// Shared directories whose group and mode must never be rewritten, even when a
// rule points install_path straight at one of them.
const SHARED_DIRECTORIES = new Set([
  '/etc',
  '/etc/pki',
  '/etc/pki/tls',
  '/etc/pki/tls/certs',
  '/etc/pki/tls/private',
  '/etc/ssl',
  '/etc/ssl/certs',
  '/etc/ssl/private',
  '/home',
  '/opt',
  '/root',
  '/run',
  '/srv',
  '/tmp',
  '/usr',
  '/usr/local',
  '/usr/local/etc',
  '/var',
  '/var/lib',
])

function isSharedDirectory(dir: string): boolean {
  const resolved = path.resolve(dir)
  return resolved === path.parse(resolved).root
    || resolved === os.homedir()
    || SHARED_DIRECTORIES.has(resolved)
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/**
 * Existing graft-owned directories that a group member must pass through to
 * reach `dir`: everything from its parent up to `certDir`, plus the "graft"
 * directory holding `certDir` (e.g. /etc/graft). `certDir` itself is included
 * when it is `dir` but is not being handed to the group.
 */
function graftAncestors(dir: string, certDir: string, managed: boolean): string[] {
  if (!isWithin(certDir, dir)) {
    return []
  }
  const found: string[] = []
  if (dir !== certDir) {
    let current = dir
    do {
      current = path.dirname(current)
      found.push(current)
    } while (current !== certDir)
  }
  else if (!managed) {
    found.push(certDir)
  }
  if (path.basename(path.dirname(certDir)) === 'graft') {
    found.push(path.dirname(certDir))
  }
  return found
}

/**
 * Adds 0755 to a directory so service users can reach the group-owned directory
 * below it. Files keep their own modes, so secrets next to it stay private.
 */
async function ensureTraversable(dir: string, created: boolean, warnings: string[]): Promise<void> {
  const mode = (await stat(dir)).mode & 0o7777
  if ((mode & 0o755) === 0o755) {
    return
  }
  // The realpath check keeps a symlink from redirecting chmod to a shared directory.
  if (!created && (isSharedDirectory(dir) || isSharedDirectory(await realpath(dir)) || (mode & 0o1002) !== 0)) {
    warnings.push(`Left mode of shared directory ${dir} unchanged`)
    return
  }
  try {
    await chmod(dir, mode | 0o755)
  }
  catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (created || (code !== 'EPERM' && code !== 'EACCES')) {
      throw err
    }
    warnings.push(`Could not make ${dir} traversable (${code})`)
  }
}

/**
 * Creates `dir` if needed and, when a group applies, makes it group-traversable
 * along with the graft-owned and newly created directories above it. An existing
 * `dir` only changes group and mode when `managed` (directory mode).
 */
async function prepareDirectory(
  dir: string,
  gid: number | undefined,
  managed: boolean,
  certDir: string | undefined,
  warnings: string[],
): Promise<void> {
  const firstCreated = await mkdir(dir, { recursive: true })
  if (gid === undefined) {
    return
  }

  const created = new Set<string>()
  if (firstCreated) {
    // Parents created here must stay traversable even under a strict umask.
    let parent = path.dirname(dir)
    while (parent.length >= firstCreated.length) {
      created.add(parent)
      parent = path.dirname(parent)
    }
  }
  const owned = certDir === undefined
    ? []
    : graftAncestors(dir, certDir, managed || Boolean(firstCreated))
  for (const parent of new Set([
    ...created,
    ...owned,
  ])) {
    await ensureTraversable(parent, created.has(parent), warnings)
  }

  if (!firstCreated && !managed) {
    return
  }

  if (isSharedDirectory(dir) || ((await stat(dir)).mode & 0o1002) !== 0) {
    warnings.push(`Left group and mode of shared directory ${dir} unchanged`)
    return
  }

  try {
    await chown(dir, -1, gid)
    await chmod(dir, 0o750)
  }
  catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (firstCreated || (code !== 'EPERM' && code !== 'EACCES')) {
      throw err
    }
    warnings.push(`Could not change group and mode of ${dir} (${code})`)
  }
}

export interface TargetFiles {
  key?: string
  cert?: string
  chain?: string
  fullchain?: string
}

const TARGET_BUNDLE_FILES = {
  key: 'privateKey',
  cert: 'certificate',
  chain: 'chain',
  fullchain: 'fullchain',
} as const
const TARGET_SLOTS = Object.keys(TARGET_BUNDLE_FILES) as Array<keyof TargetFiles>

export function computeTargetChecksums(files: TargetFiles, bundle: AgentBundleResponse): InstalledFileChecksums {
  const checksums: InstalledFileChecksums = {}
  for (const slot of TARGET_SLOTS) {
    if (files[slot] !== undefined) {
      checksums[slot] = sha256Hex(bundle.files[TARGET_BUNDLE_FILES[slot]])
    }
  }
  return checksums
}

export async function verifyDeployedFiles(
  spec: { files: TargetFiles, group?: string, privateKeyMode?: string, certMode?: string },
  options?: { expectedChecksums?: InstalledFileChecksums, expectedFingerprint?: string | null, allowUnreadableContent?: boolean },
): Promise<{ ok: boolean, reasons: string[] }> {
  const slots = TARGET_SLOTS.filter(slot => spec.files[slot] !== undefined)
  if (slots.length === 0) {
    return {
      ok: false,
      reasons: ['No deployed files configured'],
    }
  }

  const reasons: string[] = []
  const posix = process.platform !== 'win32'
  let gid: number | undefined
  if (posix && spec.group !== undefined) {
    try {
      gid = resolveGroupId(spec.group)
    }
    catch (err) {
      reasons.push(String(err))
    }
  }

  const expectedFingerprint = options?.expectedFingerprint?.toLowerCase()
  for (const slot of slots) {
    const file = spec.files[slot]!
    let info
    try {
      info = await stat(file)
    }
    catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (!options?.allowUnreadableContent || (code !== 'EACCES' && code !== 'EPERM')) {
        reasons.push(`Cannot stat ${file} (${code ?? String(err)})`)
      }
      continue
    }
    if (!info.isFile()) {
      reasons.push(`${file} is not a regular file`)
      continue
    }

    if (posix) {
      const expectedMode = slot === 'key'
        ? spec.privateKeyMode
        : spec.certMode
      if (expectedMode !== undefined && (info.mode & 0o777) !== parseOctalMode(expectedMode)) {
        reasons.push(`${file} has mode 0${(info.mode & 0o777).toString(8).padStart(3, '0')} (expected ${expectedMode})`)
      }
      if (gid !== undefined && info.gid !== gid) {
        reasons.push(`${file} has GID ${info.gid} (expected ${gid})`)
      }
    }

    let content
    try {
      content = await readFile(file, 'utf8')
    }
    catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (!options?.allowUnreadableContent || (code !== 'EACCES' && code !== 'EPERM')) {
        reasons.push(`Cannot read ${file} (${code ?? String(err)})`)
      }
      continue
    }

    const expectedChecksum = options?.expectedChecksums?.[slot]
    if (expectedChecksum !== undefined) {
      if (sha256Hex(content) !== normalizeChecksum(expectedChecksum)) {
        reasons.push(`${file} has a checksum mismatch`)
      }
    }
    else if (slot !== 'chain' && content.trim().length === 0) {
      reasons.push(`${file} is empty`)
    }
    else if ((slot === 'cert' || slot === 'fullchain') && expectedFingerprint && /^sha256:[0-9a-f]{64}$/.test(expectedFingerprint)) {
      const pem = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/.exec(content)
      const base64 = pem?.[1]?.replace(/\s/g, '')
      const der = base64 && /^[a-z0-9+/]+={0,2}$/i.test(base64)
        ? Buffer.from(base64, 'base64')
        : undefined
      if (!der?.length || `sha256:${createHash('sha256').update(der).digest('hex')}` !== expectedFingerprint) {
        reasons.push(`${file} has a certificate fingerprint mismatch`)
      }
    }
  }

  return { ok: reasons.length === 0, reasons }
}

export interface DeploymentSpec {
  /** Set in directory mode; null when only explicit files are written. */
  installDir: string | null
  /** Resolved `defaults.cert_dir`, which graft keeps traversable for groups. */
  certDir?: string
  files: TargetFiles
  group?: string
  privateKeyMode: string
  certMode: string
}

/**
 * Writes the private key FIRST, then cert, chain, and fullchain, each
 * atomically. Only the files named by the spec are written.
 */
export async function deployBundleFiles(
  spec: DeploymentSpec,
  bundle: AgentBundleResponse,
): Promise<{ warnings: string[] }> {
  const privMode = parseOctalMode(spec.privateKeyMode)
  const certMode = parseOctalMode(spec.certMode)
  const gid = spec.group !== undefined && process.platform !== 'win32'
    ? resolveGroupId(spec.group)
    : undefined
  const warnings: string[] = []

  const writes = [
    { target: spec.files.key, content: bundle.files.privateKey, mode: privMode },
    { target: spec.files.cert, content: bundle.files.certificate, mode: certMode },
    { target: spec.files.chain, content: bundle.files.chain, mode: certMode },
    { target: spec.files.fullchain, content: bundle.files.fullchain, mode: certMode },
  ]

  if (spec.installDir) {
    await prepareDirectory(spec.installDir, gid, true, spec.certDir, warnings)
  }
  const prepared = new Set<string>(spec.installDir
    ? [spec.installDir]
    : [])
  for (const { target } of writes) {
    if (target && !prepared.has(path.dirname(target))) {
      prepared.add(path.dirname(target))
      await prepareDirectory(path.dirname(target), gid, false, spec.certDir, warnings)
    }
  }

  for (const { target, content, mode } of writes) {
    if (target) {
      await atomicWriteFile(target, content, mode, { gid })
    }
  }

  return { warnings }
}

export interface HookExecutionResult {
  command: string
  exitCode: number
  stdout: string
  stderr: string
  timedOut: boolean
}

const MAX_HOOK_OUTPUT_BYTES = 64 * 1024

function killProcessTree(pid: number, fallback: () => void): void {
  if (pid > 0) {
    try {
      // Negative pid signals the process group. The child is started detached
      // so it is the group leader; this also stops grandchildren that would
      // otherwise keep the stdio pipes open after the shell is gone.
      process.kill(-pid, 'SIGKILL')
      return
    }
    catch {
      // Group is already gone, or this pid is not a group leader.
    }
  }
  try {
    fallback()
  }
  catch {
    // process may already have exited
  }
}

function killWindowsProcessTree(pid: number, fallback: () => void): void {
  if (pid > 0) {
    try {
      // /T also terminates grandchildren that would otherwise keep the stdio
      // pipes open after the shell is gone.
      Bun.spawnSync([
        'taskkill',
        '/pid',
        String(pid),
        '/T',
        '/F',
      ])
    }
    catch {
      // taskkill is unavailable; the fallback still stops the shell.
    }
  }
  try {
    fallback()
  }
  catch {
    // process may already have exited
  }
}

function spawnHookShell(command: string, extraEnv?: Record<string, string>) {
  const options = {
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      ...extraEnv,
    },
  } as const

  if (process.platform === 'win32') {
    // cmd.exe does not understand the default argv escaping (\"), so pass the
    // command verbatim inside one pair of quotes, which /s strips again.
    // Not detached: that would open a new console window.
    return Bun.spawn([
      process.env.ComSpec || 'cmd.exe',
      '/d',
      '/s',
      '/c',
      `"${command}"`,
    ], {
      ...options,
      windowsHide: true,
      windowsVerbatimArguments: true,
    })
  }

  return Bun.spawn(['/bin/sh', '-c', command], {
    ...options,
    // setsid: timeout must kill the whole group, not only the shell.
    // `sh -c 'sleep 30'` otherwise leaves `sleep` holding the pipes and the
    // hook waits until that child exits on its own.
    detached: true,
  })
}

/**
 * Reads a hook stream up to `maxBytes`, discarding the rest so a noisy command
 * cannot buffer without bound. Captured text longer than the cap ends with a
 * truncation marker.
 */
async function readCapped(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (!value || value.byteLength === 0) {
        continue
      }
      if (total < maxBytes) {
        const room = maxBytes - total
        const slice = value.byteLength > room
          ? value.subarray(0, room)
          : value
        // Copy: the underlying buffer may be reused on the next read.
        chunks.push(new Uint8Array(slice))
        total += slice.byteLength
        if (value.byteLength > room) {
          truncated = true
        }
      }
      else {
        truncated = true
      }
    }
  }
  finally {
    try {
      reader.releaseLock()
    }
    catch {
      // already released
    }
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  let text = new TextDecoder().decode(merged)
  if (truncated) {
    text = `${text}\n...[truncated]`
  }
  return text
}

export async function runReloadHook(
  command: string,
  timeoutMs: number,
  extraEnv?: Record<string, string>,
): Promise<HookExecutionResult> {
  const proc = spawnHookShell(command, extraEnv)

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    const killTree = process.platform === 'win32'
      ? killWindowsProcessTree
      : killProcessTree
    killTree(proc.pid, () => {
      proc.kill('SIGKILL')
    })
  }, timeoutMs)

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      readCapped(proc.stdout, MAX_HOOK_OUTPUT_BYTES),
      readCapped(proc.stderr, MAX_HOOK_OUTPUT_BYTES),
      proc.exited,
    ])

    if (timedOut) {
      const timeoutNote = `Hook timed out after ${timeoutMs}ms`
      const combinedStderr = stderr
        ? `${stderr.trimEnd()}\n${timeoutNote}`
        : timeoutNote
      return {
        command,
        exitCode: 124,
        stdout,
        stderr: combinedStderr,
        timedOut: true,
      }
    }

    return {
      command,
      exitCode,
      stdout,
      stderr,
      timedOut: false,
    }
  }
  catch (err) {
    if (timedOut) {
      return {
        command,
        exitCode: 124,
        stdout: '',
        stderr: `Hook timed out after ${timeoutMs}ms`,
        timedOut: true,
      }
    }
    throw err
  }
  finally {
    clearTimeout(timer)
  }
}
