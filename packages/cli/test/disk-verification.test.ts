import type { AgentBundleResponse } from '@graft/contract'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { executeDoctor } from '../src/commands/doctor'
import { executePull } from '../src/commands/pull'
import { executeStatus } from '../src/commands/status'
import { GraftConfigSchema, saveConfig } from '../src/config'
import { computeTargetChecksums, sha256Hex, verifyDeployedFiles } from '../src/deploy'
import { getStateFilePath, loadState, saveState } from '../src/state'

const HOST_TOKEN = 'gft_hst_test_disk_verification'
const COMMON_NAME = 'example.com'
const CERT_ID = 'cert_disk'
const RELOAD_COMMAND = 'echo reloaded'
const POSIX = process.platform !== 'win32'
const SERVER_URL = 'https://example.org'

const leafDer = Buffer.from('MAMCAQE=', 'base64')
const otherLeafDer = Buffer.from('MAMCAQI=', 'base64')
const leaf = '-----BEGIN CERTIFICATE-----\nMAMCAQE=\n-----END CERTIFICATE-----\n'
const otherLeaf = '-----BEGIN CERTIFICATE-----\nMAMCAQI=\n-----END CERTIFICATE-----\n'
const privateKey = 'fixture private key\n'
const otherPrivateKey = 'fixture private key v2\n'
const fingerprint = `sha256:${createHash('sha256').update(leafDer).digest('hex')}`
const fingerprintV2 = `sha256:${createHash('sha256').update(otherLeafDer).digest('hex')}`
const checksums = {
  key: sha256Hex(privateKey),
  cert: sha256Hex(leaf),
  chain: sha256Hex(''),
  fullchain: sha256Hex(leaf),
}
const checksumsV2 = {
  key: sha256Hex(otherPrivateKey),
  cert: sha256Hex(otherLeaf),
  chain: sha256Hex(''),
  fullchain: sha256Hex(otherLeaf),
}
const bundle: AgentBundleResponse = {
  certificateId: CERT_ID,
  commonName: COMMON_NAME,
  subjectAltNames: [COMMON_NAME],
  versionId: 'ver_disk',
  versionNumber: 1,
  serial: '01',
  fingerprint,
  notBefore: 1_700_000_000_000,
  notAfter: 1_800_000_000_000,
  files: {
    privateKey,
    certificate: leaf,
    chain: '',
    fullchain: leaf,
  },
  checksums: {
    privateKey: checksums.key,
    certificate: checksums.cert,
    chain: checksums.chain,
    fullchain: checksums.fullchain,
  },
}
const bundleV2: AgentBundleResponse = {
  ...bundle,
  versionId: 'ver_disk_2',
  versionNumber: 2,
  serial: '02',
  fingerprint: fingerprintV2,
  files: {
    privateKey: otherPrivateKey,
    certificate: otherLeaf,
    chain: '',
    fullchain: otherLeaf,
  },
  checksums: {
    privateKey: checksumsV2.key,
    certificate: checksumsV2.cert,
    chain: checksumsV2.chain,
    fullchain: checksumsV2.fullchain,
  },
}

let restoreFetch: () => void
let workDir: string
let dataDir: string
let certDir: string
let options: { config: string }
let files: { key: string, cert: string, chain: string, fullchain: string }
let bundleRequests: Array<string | null>
let online: boolean
let activeBundle: AgentBundleResponse
let forceBundleStatus: number | null

beforeEach(async () => {
  online = true
  activeBundle = bundle
  forceBundleStatus = null
  bundleRequests = []
  const fetchBundleAndConfig = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!online) {
        throw new Error('Server offline')
      }
      const { files: _files, checksums: _checksums, serial: _serial, ...grant } = activeBundle
      const request = new Request(input, init)
      switch (new URL(request.url).pathname) {
        case '/health':
          return Response.json({ ok: true })
        case '/api/v1/agent/config':
          return Response.json({
            host: { id: 'host_disk', name: 'test host' },
            checkinIntervalSeconds: 300,
            certificates: [
              { ...grant, name: activeBundle.commonName },
            ],
          })
        case `/api/v1/agent/certificates/${CERT_ID}/bundle`: {
          const etag = request.headers.get('if-none-match')
          bundleRequests.push(etag)
          if (forceBundleStatus !== null) {
            return new Response(null, { status: forceBundleStatus })
          }
          return etag === `"${activeBundle.fingerprint}"`
            ? new Response(null, { status: 304 })
            : Response.json(activeBundle)
        }
        case '/api/v1/agent/status':
          return Response.json({ ok: true })
        default:
          return new Response(null, { status: 404 })
      }
    },
    { preconnect: fetch.preconnect },
  )
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(fetchBundleAndConfig)
  restoreFetch = () => fetchMock.mockRestore()
  workDir = await mkdtemp(path.join(os.tmpdir(), 'graft-cli-disk-'))
  dataDir = path.join(workDir, 'data')
  const certRoot = path.join(workDir, 'certs')
  certDir = path.join(certRoot, COMMON_NAME)
  files = {
    key: path.join(certDir, 'privkey.pem'),
    cert: path.join(certDir, 'cert.pem'),
    chain: path.join(certDir, 'chain.pem'),
    fullchain: path.join(certDir, 'fullchain.pem'),
  }
  options = {
    config: path.join(workDir, 'graft.toml'),
  }
  await saveConfig(options.config, GraftConfigSchema.parse({
    server_url: SERVER_URL,
    token: HOST_TOKEN,
    data_dir: dataDir,
    defaults: { cert_dir: certRoot },
    certificates: [
      {
        id: CERT_ID,
        reload_hooks: [RELOAD_COMMAND],
      },
    ],
  }))
})

afterEach(async () => {
  restoreFetch()
  await rm(workDir, { recursive: true, force: true })
})

async function initialDeployment() {
  const result = await executePull(options)
  expect(result.certificates[0]?.action).toBe('deployed')
  bundleRequests = []
}

async function removeDeployedFiles() {
  await Promise.all(Object.values(files).map(file => unlink(file)))
  expect(await readdir(certDir)).toEqual([])
}

async function makeLegacyState() {
  const state = await loadState(dataDir)
  for (const local of Object.values(state.certificates)) {
    delete local.installedChecksums
  }
  await saveState(dataDir, state)
}

async function appliedTarget() {
  const state = await loadState(dataDir)
  expect(Object.keys(state.certificates)).toHaveLength(1)
  return Object.values(state.certificates)[0]!
}

async function expectRestored() {
  const result = await executePull(options)
  expect(result.ok).toBe(true)
  expect(result.certificates[0]).toMatchObject({
    action: 'deployed',
    hooks: [
      {
        command: RELOAD_COMMAND,
        exitCode: 0,
        stdout: expect.stringContaining('reloaded'),
      },
    ],
  })
  expect(bundleRequests).toEqual([null])
  expect(await readFile(files.key, 'utf8')).toBe(privateKey)
  expect(await readFile(files.cert, 'utf8')).toBe(leaf)
  expect(await readFile(files.chain, 'utf8')).toBe('')
  expect(await readFile(files.fullchain, 'utf8')).toBe(leaf)
  expect(await appliedTarget()).toMatchObject({ appliedFingerprint: fingerprint, installedChecksums: checksums })
}

test('pull fetches and reloads when the certificate directory is empty', async () => {
  await initialDeployment()
  await removeDeployedFiles()
  await expectRestored()
})

test('pull keeps an intact deployment conditional and preserves checksums on 304', async () => {
  await initialDeployment()
  const result = await executePull(options)
  expect(result.certificates[0]).toMatchObject({ action: 'not_modified', hooks: [] })
  expect(bundleRequests).toEqual([`"${fingerprint}"`])
  expect((await appliedTarget()).installedChecksums).toEqual(checksums)
})

test.each([
  ['missing certificate', 'cert', null],
  ['empty certificate', 'cert', ' \n'],
  [
    'malformed PEM payload',
    'cert',
    leaf.replace('MAM', 'M!AM'),
  ],
  ['wrong DER certificate', 'cert', otherLeaf],
  ['wrong first certificate in fullchain', 'fullchain', otherLeaf + leaf],
] as const)('pull repairs legacy state with %s', async (_label, slot, replacement) => {
  await initialDeployment()
  await makeLegacyState()
  if (replacement === null) {
    await unlink(files[slot])
  }
  else {
    await writeFile(files[slot], replacement)
  }
  await expectRestored()
})

test('intact legacy files still get a 304 and skip reload', async () => {
  await initialDeployment()
  await makeLegacyState()
  const result = await executePull(options)
  expect(result.certificates[0]).toMatchObject({ action: 'not_modified', hooks: [] })
  expect(bundleRequests).toEqual([`"${fingerprint}"`])
  expect((await appliedTarget()).installedChecksums).toBeUndefined()
})

test.each(['key', 'cert'] as const)('pull restores a modified %s file', async (slot) => {
  await initialDeployment()
  await writeFile(files[slot], 'tampered\n')
  await expectRestored()
})

test.skipIf(!POSIX)('pull restores a drifted private key mode', async () => {
  await initialDeployment()
  await chmod(files.key, 0o644)
  await expectRestored()
  expect((await stat(files.key)).mode & 0o777).toBe(0o600)
})

test('a directory in place of a deployed file clears applied state when repair fails', async () => {
  await initialDeployment()
  await unlink(files.cert)
  await mkdir(files.cert)
  const result = await executePull(options)
  expect(result.ok).toBe(false)
  expect(result.certificates[0]).toMatchObject({
    action: 'deploy_error',
    error: expect.stringContaining('Failed to write certificate files'),
    hooks: [],
  })
  expect(bundleRequests).toEqual([null])
  expect((await stat(files.cert)).isDirectory()).toBe(true)
  const local = await appliedTarget()
  expect(local.appliedFingerprint).toBeNull()
  expect(local.installedChecksums).toBeUndefined()
})

test.each([
  ['after drift', false],
  ['with --force', true],
] as const)('same-version reload failure is retried %s', async (_label, force) => {
  await initialDeployment()
  if (!force) {
    await unlink(files.cert)
  }
  const failed = await executePull({
    ...options,
    force,
    reloadCmd: [
      POSIX ? 'exit 1' : 'exit /b 1',
    ],
  })
  expect(failed.certificates[0]?.action).toBe('hook_error')
  expect(bundleRequests).toEqual([null])
  expect(await appliedTarget()).toMatchObject({
    appliedFingerprint: null,
    lastAppliedAt: null,
    installedChecksums: checksums,
  })
  bundleRequests = []
  await expectRestored()
})

test('dry run requests the full bundle without restoring files or updating state', async () => {
  await initialDeployment()
  await removeDeployedFiles()
  const stateFile = getStateFilePath(dataDir)
  const before = await readFile(stateFile, 'utf8')
  const result = await executePull({ ...options, dryRun: true })
  expect(result.certificates[0]).toMatchObject({
    action: 'dry_run',
    hooks: [
      { command: RELOAD_COMMAND, stdout: '[dry-run] skipped' },
    ],
  })
  expect(result.statusReported).toBe(false)
  expect(bundleRequests).toEqual([null])
  expect(await readdir(certDir)).toEqual([])
  expect(await readFile(stateFile, 'utf8')).toBe(before)
})

async function expectDriftAndRecovery() {
  expect((await executeStatus(options)).certificates[0]?.syncState).toBe('drifted')
  online = false
  const offline = await executeStatus(options)
  expect(offline.serverReachable).toBe(false)
  expect(offline.certificates[0]?.syncState).toBe('drifted')
  online = true
  await expectRestored()
  expect((await executeStatus(options)).certificates[0]?.syncState).toBe('in_sync')
}

test('status reports missing files online and offline', async () => {
  await initialDeployment()
  await removeDeployedFiles()
  await expectDriftAndRecovery()
})

test('status reports modified files online and offline', async () => {
  await initialDeployment()
  await writeFile(files.key, 'tampered\n')
  await expectDriftAndRecovery()
})

test.skipIf(!POSIX)('status reports mode drift online and offline', async () => {
  await initialDeployment()
  await chmod(files.key, 0o644)
  await expectDriftAndRecovery()
})

test('doctor warns about missing and modified files and passes after repair', async () => {
  const checkName = 'Deployed certificates'
  expect((await executeDoctor(options)).checks.find(check => check.name === checkName)).toBeUndefined()
  await initialDeployment()
  await unlink(files.cert)
  await writeFile(files.key, 'tampered\n')
  const result = await executeDoctor(options)
  expect(result.ok).toBe(true)
  const check = result.checks.find(check => check.name === checkName)
  expect(check?.status).toBe('warn')
  expect(check?.detail).toContain(COMMON_NAME)
  expect(check?.detail).toContain(files.cert)
  expect(check?.detail).toContain(files.key)
  expect(check?.detail).toContain('graft pull')
  await expectRestored()
  expect((await executeDoctor(options)).checks.find(check => check.name === checkName)?.status).toBe('pass')
})

test('verification requires at least one configured slot', async () => {
  expect(await verifyDeployedFiles({ files: {} })).toMatchObject({
    ok: false,
    reasons: [
      expect.any(String),
    ],
  })
})

test('only configured slots contribute checksums', () => {
  expect(computeTargetChecksums({ chain: files.chain }, bundle)).toEqual({ chain: checksums.chain })
})

test.skipIf(!POSIX)('verification checks configured group ownership', async () => {
  await initialDeployment()
  const { gid } = await stat(files.key)
  const keyOnly = {
    files: { key: files.key },
  }
  expect((await verifyDeployedFiles({
    ...keyOnly,
    group: String(gid),
  })).ok).toBe(true)
  const wrongGroup = await verifyDeployedFiles({
    ...keyOnly,
    group: String(gid + 1),
  })
  expect(wrongGroup.ok).toBe(false)
  expect(wrongGroup.reasons.some(r => r.includes('GID'))).toBe(true)
})

test.skipIf(!POSIX || process.getuid?.() === 0)('diagnostics can skip unreadable content after checking metadata', async () => {
  await initialDeployment()
  await chmod(files.key, 0o000)
  const spec = {
    files: { key: files.key },
    privateKeyMode: '0000',
  }
  expect((await verifyDeployedFiles(spec, { expectedChecksums: checksums })).ok).toBe(false)
  expect((await verifyDeployedFiles(spec, { expectedChecksums: checksums, allowUnreadableContent: true })).ok).toBe(true)
  const modeMismatch = await verifyDeployedFiles({ ...spec, privateKeyMode: '0600' }, { allowUnreadableContent: true })
  expect(modeMismatch.ok).toBe(false)
  expect(modeMismatch.reasons[0]).toContain('0000')
})

test('renewal hook failure keeps v1 applied and retries v2 unconditionally', async () => {
  await initialDeployment()
  activeBundle = bundleV2
  const failed = await executePull({
    ...options,
    reloadCmd: [
      POSIX ? 'exit 1' : 'exit /b 1',
    ],
  })
  expect(failed.ok).toBe(false)
  expect(failed.certificates[0]?.action).toBe('hook_error')
  expect(bundleRequests).toEqual([`"${fingerprint}"`])
  expect(await readFile(files.cert, 'utf8')).toBe(otherLeaf)
  expect(await appliedTarget()).toMatchObject({
    pulledFingerprint: fingerprintV2,
    appliedFingerprint: fingerprint,
    installedChecksums: checksumsV2,
  })

  bundleRequests = []
  const retried = await executePull(options)
  expect(retried.ok).toBe(true)
  expect(retried.certificates[0]?.action).toBe('deployed')
  expect(bundleRequests).toEqual([null])
  expect(await readFile(files.cert, 'utf8')).toBe(otherLeaf)
  expect(await appliedTarget()).toMatchObject({
    pulledFingerprint: fingerprintV2,
    appliedFingerprint: fingerprintV2,
    installedChecksums: checksumsV2,
  })
})

test('renewal hook failure followed by server rollback to v1 pulls unconditionally and restores v1', async () => {
  await initialDeployment()
  activeBundle = bundleV2
  const failed = await executePull({
    ...options,
    reloadCmd: [
      POSIX ? 'exit 1' : 'exit /b 1',
    ],
  })
  expect(failed.ok).toBe(false)
  expect(failed.certificates[0]?.action).toBe('hook_error')
  expect(await readFile(files.cert, 'utf8')).toBe(otherLeaf)
  expect(await appliedTarget()).toMatchObject({
    pulledFingerprint: fingerprintV2,
    appliedFingerprint: fingerprint,
  })

  activeBundle = bundle
  bundleRequests = []
  await expectRestored()
})

test.skipIf(!POSIX)('offline status detects mode drift for CLI-flag targets using installedPermissions', async () => {
  const cliDir = path.join(workDir, 'cli-target')
  const pull = await executePull({
    ...options,
    cert: CERT_ID,
    installPath: cliDir,
    keyMode: '0600',
    certMode: '0640',
  })
  expect(pull.ok).toBe(true)
  expect(pull.certificates[0]?.action).toBe('deployed')
  expect(await appliedTarget()).toMatchObject({
    source: 'cli',
    installedPermissions: {
      privateKeyMode: '0600',
      certMode: '0640',
    },
  })

  await chmod(path.join(cliDir, 'privkey.pem'), 0o644)
  online = false
  const drifted = await executeStatus(options)
  expect(drifted.serverReachable).toBe(false)
  expect(drifted.certificates).toHaveLength(1)
  expect(drifted.certificates[0]?.syncState).toBe('drifted')

  await chmod(path.join(cliDir, 'privkey.pem'), 0o600)
  expect((await executeStatus(options)).certificates[0]?.syncState).toBe('unknown')
})

test.skipIf(!POSIX)('doctor online uses online plan for SAN-matched rules and detects mode drift', async () => {
  const sanDir = path.join(workDir, 'san-target')
  activeBundle = {
    ...bundle,
    subjectAltNames: [COMMON_NAME, 'san.example.com'],
  }
  await saveConfig(options.config, GraftConfigSchema.parse({
    server_url: SERVER_URL,
    token: HOST_TOKEN,
    data_dir: dataDir,
    defaults: {
      cert_dir: path.join(workDir, 'certs'),
    },
    certificates: [
      {
        domain: 'san.example.com',
        install_path: sanDir,
        private_key_mode: '0600',
        cert_mode: '0640',
      },
    ],
  }))

  const pull = await executePull(options)
  expect(pull.ok).toBe(true)
  expect(pull.certificates[0]?.action).toBe('deployed')

  // Drop installedPermissions so only the online plan (matching the SAN) supplies cert_mode.
  const state = await loadState(dataDir)
  for (const local of Object.values(state.certificates)) {
    delete local.installedPermissions
  }
  await saveState(dataDir, state)

  await chmod(path.join(sanDir, 'cert.pem'), 0o644)
  const result = await executeDoctor(options)
  const check = result.checks.find(c => c.name === 'Deployed certificates')
  expect(check?.status).toBe('warn')
  expect(check?.detail).toContain('0644')
  expect(check?.detail).toContain('0640')
})

test('status keeps hook_error precedence even when files are missing', async () => {
  await initialDeployment()
  activeBundle = bundleV2
  const failed = await executePull({
    ...options,
    reloadCmd: [
      POSIX ? 'exit 1' : 'exit /b 1',
    ],
  })
  expect(failed.certificates[0]?.action).toBe('hook_error')
  await removeDeployedFiles()
  expect((await executeStatus(options)).certificates[0]?.syncState).toBe('hook_error')
  online = false
  expect((await executeStatus(options)).certificates[0]?.syncState).toBe('hook_error')
})

test('status keeps deploy_error precedence even when files are missing', async () => {
  await initialDeployment()
  forceBundleStatus = 500
  const failed = await executePull({ ...options, force: true })
  expect(failed.certificates[0]?.action).toBe('deploy_error')
  forceBundleStatus = null
  await removeDeployedFiles()
  expect((await executeStatus(options)).certificates[0]?.syncState).toBe('deploy_error')
  online = false
  expect((await executeStatus(options)).certificates[0]?.syncState).toBe('deploy_error')
})

test('unconditional 304 response from server is rejected as deploy_error', async () => {
  forceBundleStatus = 304
  const result = await executePull(options)
  expect(result.ok).toBe(false)
  expect(bundleRequests).toEqual([null])
  expect(result.certificates[0]).toMatchObject({
    action: 'deploy_error',
    error: expect.stringContaining('304'),
    hooks: [],
  })
})

test.skipIf(!POSIX || process.getuid?.() === 0)('diagnostics skip stat EACCES when allowUnreadableContent is enabled', async () => {
  await initialDeployment()
  await chmod(certDir, 0o000)
  try {
    const spec = {
      files,
      privateKeyMode: '0600',
      certMode: '0644',
    }
    expect((await verifyDeployedFiles(spec, { expectedChecksums: checksums })).ok).toBe(false)
    expect((await verifyDeployedFiles(spec, { expectedChecksums: checksums, allowUnreadableContent: true })).ok).toBe(true)
  }
  finally {
    await chmod(certDir, 0o755)
  }
})

test.skipIf(!POSIX || process.getuid?.() === 0)('doctor warns when local state file cannot be read', async () => {
  await initialDeployment()
  const stateFile = getStateFilePath(dataDir)
  await chmod(stateFile, 0o000)
  try {
    const result = await executeDoctor(options)
    const check = result.checks.find(c => c.name === 'Deployed certificates')
    expect(check?.status).toBe('warn')
    expect(check?.detail).toContain('Could not read local state')
  }
  finally {
    await chmod(stateFile, 0o600)
  }
})

test.skipIf(!POSIX)('offline status matches wildcard commonName domain rules via planTrackedTargets', async () => {
  const wildcardDir = path.join(workDir, 'wildcard-target')
  activeBundle = {
    ...bundle,
    commonName: '*.example.com',
    subjectAltNames: ['*.example.com'],
  }
  await saveConfig(options.config, GraftConfigSchema.parse({
    server_url: SERVER_URL,
    token: HOST_TOKEN,
    data_dir: dataDir,
    defaults: {
      cert_dir: path.join(workDir, 'certs'),
    },
    certificates: [
      {
        domain: 'app.example.com',
        install_path: wildcardDir,
        private_key_mode: '0600',
        cert_mode: '0640',
      },
    ],
  }))

  const pull = await executePull(options)
  expect(pull.ok).toBe(true)

  // Drop installedPermissions so only planTrackedTargets matching *.example.com supplies cert_mode.
  const state = await loadState(dataDir)
  for (const local of Object.values(state.certificates)) {
    delete local.installedPermissions
  }
  await saveState(dataDir, state)

  await chmod(path.join(wildcardDir, 'cert.pem'), 0o644)
  online = false
  expect((await executeStatus(options)).certificates[0]?.syncState).toBe('drifted')
})
