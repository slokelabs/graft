import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { expandHome } from './config'

export const LocalHookResultSchema = z.object({
  command: z.string(),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  ranAt: z.number(),
})
export type LocalHookResult = z.infer<typeof LocalHookResultSchema>

export const InstalledFilesSchema = z.object({
  key: z.string().optional(),
  cert: z.string().optional(),
  chain: z.string().optional(),
  fullchain: z.string().optional(),
})

export const InstalledFileChecksumsSchema = z.object({
  key: z.string().optional(),
  cert: z.string().optional(),
  chain: z.string().optional(),
  fullchain: z.string().optional(),
})
export type InstalledFileChecksums = z.infer<typeof InstalledFileChecksumsSchema>

export const InstalledPermissionsSchema = z.object({
  group: z.string().optional(),
  privateKeyMode: z.string().optional(),
  certMode: z.string().optional(),
})
export type InstalledPermissions = z.infer<typeof InstalledPermissionsSchema>

export const LocalCertStateSchema = z.object({
  certificateId: z.string(),
  /** Fingerprint of the local destination, group, and modes. */
  targetKey: z.string().default(''),
  /** "cli" when destination or permissions came from `graft pull` flags. */
  source: z.enum(['config', 'cli']).default('config'),
  installedFiles: InstalledFilesSchema.default({}),
  installedChecksums: InstalledFileChecksumsSchema.optional(),
  installedPermissions: InstalledPermissionsSchema.optional(),
  name: z.string(),
  commonName: z.string(),
  versionId: z.string().nullable(),
  versionNumber: z.number().int().nullable(),
  pulledFingerprint: z.string().nullable(),
  appliedFingerprint: z.string().nullable(),
  installPath: z.string(),
  notBefore: z.number().nullable(),
  notAfter: z.number().nullable(),
  lastPullAt: z.number().nullable(),
  lastAppliedAt: z.number().nullable(),
  lastStatus: z.enum([
    'pulled',
    'deployed',
    'not_modified',
    'deploy_error',
  ]),
  lastError: z.string().nullable(),
  lastHookResults: z.array(LocalHookResultSchema).default([]),
})
export type LocalCertState = z.infer<typeof LocalCertStateSchema>

export const LocalStateSchema = z.object({
  version: z.literal(1).default(1),
  hostId: z.string().optional(),
  hostName: z.string().optional(),
  lastRunAt: z.number().optional(),
  /** Keyed by getCertStateKey(): one entry per certificate and destination. */
  certificates: z.record(z.string(), LocalCertStateSchema).default({}),
})
export type LocalState = z.infer<typeof LocalStateSchema>

export function getStateFilePath(dataDir: string): string {
  return path.join(path.resolve(expandHome(dataDir)), 'state.json')
}

export function getCertStateKey(certificateId: string, targetKey: string): string {
  return `${certificateId}#${targetKey}`
}

export function createEmptyState(): LocalState {
  return {
    version: 1,
    certificates: {},
  }
}

export async function loadState(dataDir: string): Promise<LocalState> {
  const filePath = getStateFilePath(dataDir)
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return createEmptyState()
    }
    throw err
  }

  try {
    const parsed: unknown = JSON.parse(raw)
    return LocalStateSchema.parse(parsed)
  }
  catch {
    return createEmptyState()
  }
}

export async function saveState(dataDir: string, state: LocalState): Promise<void> {
  const resolvedDir = path.resolve(expandHome(dataDir))
  await mkdir(resolvedDir, { recursive: true })

  const filePath = path.join(resolvedDir, 'state.json')
  const tmpPath = path.join(
    resolvedDir,
    `.state.json.tmp-${process.pid}-${randomBytes(6).toString('hex')}`,
  )
  const payload = `${JSON.stringify(state, null, 2)}\n`

  try {
    await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
    await rename(tmpPath, filePath)
  }
  catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}
