import type { AgentBundleResponse, AgentStatusReport } from '@graft/contract'
import type { GraftConfig } from '../src/config'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { runDaemonCommand } from '../src/commands/daemon'
import {
  generateCronLine,
  generateLaunchdPlist,
  generateSystemdUnits,
  generateWindowsTaskCommand,
} from '../src/commands/install'
import { executePull } from '../src/commands/pull'
import {
  expandHome,
  parseConfigToml,
  parseOctalMode,
  resolveAuthToken,
} from '../src/config'
import {
  atomicWriteFile,
  runReloadHook,
  sanitizeCommonName,
  sha256Hex,
  verifyBundleChecksums,
} from '../src/deploy'
import { isValidDuration, parseDurationMs, parseIntervalSeconds } from '../src/duration'
import { mergeHooks, planTargets } from '../src/targets'

const CLI_ENTRY = path.resolve(import.meta.dir, '../src/index.ts')
const HOST_TOKEN = 'gft_hst_edge_case_token_abcdef'
const CERT_ID = 'cert_edge_case'
const OUTPUT_CAP = 64 * 1024

interface CliRunResult {
  exitCode: number
  stdout: string
  stderr: string
}

async function runCli(args: string[], env?: Record<string, string>): Promise<CliRunResult> {
  const proc = Bun.spawn([process.execPath, CLI_ENTRY, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      ...env,
    },
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { exitCode, stdout, stderr }
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) {
      return
    }
    await Bun.sleep(20)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  }
  catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function escapesBase(base: string, target: string): boolean {
  const relative = path.relative(base, target)
  return relative === '..'
    || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative)
}

async function findTempFiles(dir: string): Promise<string[]> {
  const found: string[] = []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.name.includes('.tmp-')) {
      found.push(full)
    }
    if (entry.isDirectory()) {
      found.push(...await findTempFiles(full))
    }
  }
  return found
}

function flipOneByte(content: string): string {
  const bytes = Buffer.from(content, 'utf8')
  const index = Math.min(20, bytes.length - 1)
  bytes[index] = bytes[index]! ^ 0x01
  return bytes.toString('utf8')
}

function makeBundle(version: number, commonName = 'api.example.com'): AgentBundleResponse {
  const certificate = `-----BEGIN CERTIFICATE-----\nLEAF-V${version}\n-----END CERTIFICATE-----\n`
  const chain = `-----BEGIN CERTIFICATE-----\nCHAIN-V${version}\n-----END CERTIFICATE-----\n`
  const fullchain = `${certificate}${chain}`
  const privateKey = `-----BEGIN PRIVATE KEY-----\nKEY-V${version}\n-----END PRIVATE KEY-----\n`
  return {
    certificateId: CERT_ID,
    versionId: `ver_${version}`,
    versionNumber: version,
    commonName,
    subjectAltNames: [commonName],
    serial: `serial-${version}`,
    fingerprint: sha256Hex(certificate),
    notBefore: 1_700_000_000_000,
    notAfter: 1_800_000_000_000,
    files: {
      certificate,
      chain,
      fullchain,
      privateKey,
    },
    checksums: {
      certificate: sha256Hex(certificate),
      chain: sha256Hex(chain),
      fullchain: sha256Hex(fullchain),
      privateKey: sha256Hex(privateKey),
    },
  }
}

function cloneBundle(bundle: AgentBundleResponse): AgentBundleResponse {
  return {
    ...bundle,
    subjectAltNames: [...bundle.subjectAltNames],
    files: { ...bundle.files },
    checksums: { ...bundle.checksums },
  }
}

function makeConfig(overrides: {
  certDir: string
  dataDir?: string
  serverUrl?: string
  token?: string
  tokenFile?: string
  privateKeyMode?: string
  certMode?: string
  reloadTimeout?: string
  pollInterval?: string
  certificates?: GraftConfig['certificates']
}): GraftConfig {
  const config: GraftConfig = {
    server_url: overrides.serverUrl ?? 'http://127.0.0.1:9',
    data_dir: overrides.dataDir ?? overrides.certDir,
    poll_interval: overrides.pollInterval ?? '5m',
    reload_timeout: overrides.reloadTimeout ?? '30s',
    defaults: {
      cert_dir: overrides.certDir,
      private_key_mode: overrides.privateKeyMode ?? '0600',
      cert_mode: overrides.certMode ?? '0644',
    },
  }
  if (overrides.token !== undefined) {
    config.token = overrides.token
  }
  else if (overrides.tokenFile === undefined) {
    config.token = HOST_TOKEN
  }
  if (overrides.tokenFile !== undefined) {
    config.token_file = overrides.tokenFile
  }
  if (overrides.certificates !== undefined) {
    config.certificates = overrides.certificates
  }
  return config
}

function tomlBasic(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

async function writeConfigFile(file: string, config: GraftConfig): Promise<void> {
  const lines = [
    `server_url = ${tomlBasic(config.server_url)}`,
  ]
  if (config.token !== undefined) {
    lines.push(`token = ${tomlBasic(config.token)}`)
  }
  if (config.token_file !== undefined) {
    lines.push(`token_file = ${tomlBasic(config.token_file)}`)
  }
  lines.push(
    `data_dir = ${tomlBasic(config.data_dir)}`,
    `poll_interval = ${tomlBasic(config.poll_interval)}`,
    `reload_timeout = ${tomlBasic(config.reload_timeout)}`,
    '',
    '[defaults]',
    `cert_dir = ${tomlBasic(config.defaults.cert_dir)}`,
    `private_key_mode = ${tomlBasic(config.defaults.private_key_mode)}`,
    `cert_mode = ${tomlBasic(config.defaults.cert_mode)}`,
    '',
  )
  for (const cert of config.certificates ?? []) {
    lines.push('[[certificates]]')
    for (const [name, value] of Object.entries(cert)) {
      if (Array.isArray(value)) {
        lines.push(`${name} = [${value.map(hook => tomlBasic(hook)).join(', ')}]`)
      }
      else if (value !== undefined) {
        lines.push(`${name} = ${tomlBasic(value)}`)
      }
    }
    lines.push('')
  }
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${lines.join('\n')}\n`, { mode: 0o600 })
  await chmod(file, 0o600)
}

type BundleField = 'certificate' | 'chain' | 'fullchain' | 'privateKey'

interface MockAgent {
  url: string
  statusReports: AgentStatusReport[]
  bundleRequests: number
  sseConnections: number
  openSse: number
  sseMode: 'stay' | 'close-first'
  stop: () => void
  reset: () => void
  armGate: () => void
  releaseGate: () => void
  emitSync: (certificateId?: string) => void
  closeSse: () => void
}

function startMock(getBundle: () => AgentBundleResponse, token = HOST_TOKEN): MockAgent {
  const statusReports: AgentStatusReport[] = []
  let bundleRequests = 0
  let sseConnections = 0
  let gate: Promise<void> | null = null
  let openGate: (() => void) | null = null
  const sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const encoder = new TextEncoder()
  const mock: MockAgent = {
    url: '',
    statusReports,
    bundleRequests: 0,
    sseConnections: 0,
    openSse: 0,
    sseMode: 'stay',
    stop: () => {},
    reset: () => {},
    armGate: () => {},
    releaseGate: () => {},
    emitSync: () => {},
    closeSse: () => {},
  }

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url)
      if (req.method === 'GET' && url.pathname === '/health') {
        return Response.json({ ok: true, version: '0.1.0' })
      }

      const auth = req.headers.get('authorization')
      if (auth !== `Bearer ${token}`) {
        return Response.json(
          {
            error: { code: 'UNAUTHORIZED', message: 'Invalid host token' },
          },
          { status: 401 },
        )
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/agent/config') {
        const bundle = getBundle()
        return Response.json({
          host: { id: 'host_edge', name: 'edge' },
          checkinIntervalSeconds: 300,
          certificates: [
            {
              certificateId: bundle.certificateId,
              name: 'Edge',
              commonName: bundle.commonName,
              subjectAltNames: bundle.subjectAltNames,
              versionId: bundle.versionId,
              versionNumber: bundle.versionNumber,
              fingerprint: bundle.fingerprint,
              notBefore: bundle.notBefore,
              notAfter: bundle.notAfter,
            },
          ],
        })
      }

      const bundleMatch = url.pathname.match(/^\/api\/v1\/agent\/certificates\/([^/]+)\/bundle$/)
      if (req.method === 'GET' && bundleMatch) {
        bundleRequests += 1
        mock.bundleRequests = bundleRequests
        const pendingGate = gate
        if (pendingGate) {
          await pendingGate
        }
        const bundle = getBundle()
        const ifNoneMatch = req.headers.get('if-none-match')?.replace(/^"|"$/g, '')
        if (ifNoneMatch && ifNoneMatch === bundle.fingerprint) {
          return new Response(null, {
            status: 304,
            headers: { ETag: `"${bundle.fingerprint}"` },
          })
        }
        return Response.json(bundle, {
          headers: { ETag: `"${bundle.fingerprint}"` },
        })
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/agent/status') {
        statusReports.push(await req.json() as AgentStatusReport)
        return Response.json({ ok: true })
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/agent/events') {
        sseConnections += 1
        mock.sseConnections = sseConnections
        const generation = sseConnections
        let controller: ReadableStreamDefaultController<Uint8Array> | null = null
        const stream = new ReadableStream<Uint8Array>({
          start(controllerIn) {
            controller = controllerIn
            sseControllers.add(controllerIn)
            mock.openSse = sseControllers.size
            if (mock.sseMode === 'close-first' && generation === 1) {
              controllerIn.enqueue(encoder.encode(': connected\n\n'))
              controllerIn.enqueue(encoder.encode('data: {"type":"syn'))
              setTimeout(() => {
                try {
                  controllerIn.close()
                }
                catch {
                  // already closed
                }
                sseControllers.delete(controllerIn)
                mock.openSse = sseControllers.size
              }, 20)
            }
            else {
              controllerIn.enqueue(encoder.encode(': connected\n\n'))
            }
          },
          cancel() {
            if (controller) {
              sseControllers.delete(controller)
              mock.openSse = sseControllers.size
            }
          },
        })
        req.signal.addEventListener('abort', () => {
          if (!controller) {
            return
          }
          sseControllers.delete(controller)
          mock.openSse = sseControllers.size
          try {
            controller.close()
          }
          catch {
            // already closed
          }
        }, { once: true })
        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
          },
        })
      }

      return Response.json(
        {
          error: { code: 'NOT_FOUND', message: 'Not found' },
        },
        { status: 404 },
      )
    },
  })

  mock.url = `http://127.0.0.1:${server.port}`
  mock.stop = () => {
    mock.releaseGate()
    mock.closeSse()
    server.stop(true)
  }
  mock.reset = () => {
    bundleRequests = 0
    sseConnections = 0
    mock.bundleRequests = 0
    mock.sseConnections = 0
    statusReports.length = 0
  }
  mock.armGate = () => {
    gate = new Promise<void>((resolve) => {
      openGate = resolve
    })
  }
  mock.releaseGate = () => {
    const release = openGate
    gate = null
    openGate = null
    release?.()
  }
  mock.emitSync = (certificateId = CERT_ID) => {
    const chunk = encoder.encode(`data: ${JSON.stringify({
      type: 'sync',
      certificateId,
      timestamp: Date.now(),
    })}\n\n`)
    for (const controller of sseControllers) {
      try {
        controller.enqueue(chunk)
      }
      catch {
        sseControllers.delete(controller)
      }
    }
    mock.openSse = sseControllers.size
  }
  mock.closeSse = () => {
    for (const controller of sseControllers) {
      try {
        controller.close()
      }
      catch {
        // already closed
      }
    }
    sseControllers.clear()
    mock.openSse = 0
  }
  return mock
}

async function trackUnhandled<T>(run: () => Promise<T>): Promise<T> {
  const reasons: unknown[] = []
  const onRejection = (reason: unknown) => {
    reasons.push(reason)
  }
  process.on('unhandledRejection', onRejection)
  try {
    const result = await run()
    await Bun.sleep(30)
    expect(reasons).toEqual([])
    return result
  }
  finally {
    process.off('unhandledRejection', onRejection)
  }
}

let tmpRoot: string

beforeAll(async () => {
  tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'graft-cli-edge-'))
})

afterAll(async () => {
  if (tmpRoot) {
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

function grantFor(commonName: string, certificateId = CERT_ID, subjectAltNames = [commonName]) {
  return { certificateId, commonName, subjectAltNames }
}

function defaultPath(config: GraftConfig, commonName: string): string {
  return planTargets(config, [
    grantFor(commonName),
  ]).targets.get(CERT_ID)![0]!.installPath
}

describe('sanitizeCommonName and install path resolution', () => {
  test('sanitizes wildcard, traversal, blank, and dotted common names', () => {
    const cases: Array<[string, string]> = [
      ['*.example.com', '_wildcard_.example.com'],
      ['../../etc/passwd', '____etc_passwd'],
      ['a/b/c', 'a_b_c'],
      ['..', '_'],
      ['...', '_'],
      ['   ', 'certificate'],
      ['', 'certificate'],
      ['  api.example.com  ', 'api.example.com'],
      ['foo/../../../etc/passwd', 'foo_______etc_passwd'],
      ['.', 'certificate'],
      ['../', '__'],
      ['a b', 'a_b'],
    ]
    for (const [input, expected] of cases) {
      expect(sanitizeCommonName(input)).toBe(expected)
    }
  })

  test('hostile common names never resolve outside cert_dir', () => {
    const certDir = path.join(tmpRoot, 'containment')
    const config = makeConfig({ certDir })
    const names = [
      '*.example.com',
      '../../etc/passwd',
      'a/b/c',
      '..',
      '...',
      '   ',
      '',
      'foo/../../../etc/passwd',
      '.',
      '../',
      '....//....',
    ]
    for (const commonName of names) {
      const resolved = defaultPath(config, commonName)
      expect(escapesBase(path.resolve(certDir), resolved)).toBe(false)
      expect(resolved.includes(`${path.sep}..${path.sep}`)).toBe(false)
    }
    expect(defaultPath(config, '*.example.com')).toBe(path.join(path.resolve(certDir), '_wildcard_.example.com'))
    expect(defaultPath(config, 'a/b/c')).toBe(path.join(path.resolve(certDir), 'a_b_c'))
  })

  test('install path comes from the local rule or cert_dir, with tilde expansion', () => {
    expect(expandHome('~')).toBe(os.homedir())
    expect(expandHome('~/certs')).toBe(path.join(os.homedir(), 'certs'))
    expect(expandHome('~\\certs')).toBe(path.join(os.homedir(), 'certs'))
    expect(expandHome('/etc/ssl')).toBe('/etc/ssl')

    const certDir = path.join(tmpRoot, 'precedence-certs')
    const config = makeConfig({ certDir })
    expect(defaultPath(config, 'api.example.com')).toBe(path.join(path.resolve(certDir), 'api.example.com'))

    config.certificates = [
      {
        id: CERT_ID,
        reload_hooks: ['true'],
      },
    ]
    expect(defaultPath(config, 'api.example.com')).toBe(path.join(path.resolve(certDir), 'api.example.com'))

    config.certificates = [
      { id: CERT_ID, install_path: '/srv/local' },
    ]
    expect(defaultPath(config, 'api.example.com')).toBe(path.resolve('/srv/local'))

    config.certificates = [
      { domain: 'API.example.com.', install_path: '~/certs' },
    ]
    expect(defaultPath(config, 'api.example.com')).toBe(path.join(os.homedir(), 'certs'))

    config.certificates = undefined
    config.defaults = { ...config.defaults, cert_dir: '~/certs' }
    expect(defaultPath(config, '*.example.com'))
      .toBe(path.join(os.homedir(), 'certs', '_wildcard_.example.com'))
  })
})

describe('atomic deployment', () => {
  test('writes exact modes under a hostile umask and leaves no temp files', async () => {
    const dir = await mkdtemp(path.join(tmpRoot, 'atomic-ok-'))
    const keyPath = path.join(dir, 'privkey.pem')
    const certPath = path.join(dir, 'cert.pem')
    const previous = process.umask(0o077)
    try {
      await atomicWriteFile(keyPath, 'KEY', 0o640)
      await atomicWriteFile(certPath, 'CERT', 0o644)
    }
    finally {
      process.umask(previous)
    }
    expect((await stat(keyPath)).mode & 0o777).toBe(0o640)
    expect((await stat(certPath)).mode & 0o777).toBe(0o644)
    expect(await readFile(keyPath, 'utf8')).toBe('KEY')
    expect(await readFile(certPath, 'utf8')).toBe('CERT')
    expect(await findTempFiles(dir)).toEqual([])
  })

  test('failed rename removes the temp file and does not replace the target', async () => {
    const dir = await mkdtemp(path.join(tmpRoot, 'atomic-fail-'))
    const target = path.join(dir, 'cert.pem')
    await mkdir(target)
    await writeFile(path.join(target, 'keep'), 'original')
    await expect(atomicWriteFile(target, 'NEW', 0o644)).rejects.toThrow()
    expect(await readFile(path.join(target, 'keep'), 'utf8')).toBe('original')
    expect(await findTempFiles(dir)).toEqual([])
  })
})

describe('checksum verification', () => {
  test('accepts sha256-prefixed checksums and rejects a one-byte flip in every file', () => {
    const bundle = makeBundle(1)
    const prefixed = cloneBundle(bundle)
    prefixed.checksums.certificate = `  SHA256:${bundle.checksums.certificate.toUpperCase()}  `
    prefixed.checksums.privateKey = `sha256:${bundle.checksums.privateKey}`
    expect(verifyBundleChecksums(prefixed)).toEqual({ ok: true, mismatches: [] })

    const fields: BundleField[] = [
      'certificate',
      'chain',
      'fullchain',
      'privateKey',
    ]
    for (const field of fields) {
      const tampered = cloneBundle(bundle)
      tampered.files[field] = flipOneByte(tampered.files[field])
      const result = verifyBundleChecksums(tampered)
      expect(result.ok).toBe(false)
      expect(result.mismatches.some(line => line.startsWith(`${field} (`))).toBe(true)
    }
  })
})

describe('pull deployment, checksum rejection, and reload hooks', () => {
  let mock: MockAgent
  let bundle: AgentBundleResponse

  beforeAll(() => {
    bundle = makeBundle(1)
    mock = startMock(() => bundle)
  })

  afterAll(() => {
    mock.stop()
  })

  beforeEach(() => {
    mock.reset()
    mock.releaseGate()
    bundle = makeBundle(1)
  })

  test('deploys a hostile common name inside cert_dir and honors local path and modes', async () => {
    const work = await mkdtemp(path.join(tmpRoot, 'deploy-'))
    const certDir = path.join(work, 'certs')
    const dataDir = path.join(work, 'data')
    const configPath = path.join(work, 'graft.toml')

    bundle = makeBundle(1, '../../etc/passwd')
    await writeConfigFile(configPath, makeConfig({
      certDir,
      dataDir,
      serverUrl: mock.url,
    }))
    const hostile = await executePull({ config: configPath })
    expect(hostile.ok).toBe(true)
    const hostileDir = path.join(certDir, '____etc_passwd')
    expect(hostile.certificates[0]?.installPath).toBe(hostileDir)
    expect(await readFile(path.join(hostileDir, 'cert.pem'), 'utf8')).toBe(bundle.files.certificate)
    expect(await readdir(certDir)).toEqual(['____etc_passwd'])
    expect(escapesBase(certDir, hostileDir)).toBe(false)

    const localDir = path.join(work, 'from-local')
    bundle = makeBundle(2)
    const customData = path.join(work, 'data-custom')
    const customConfig = path.join(work, 'custom.toml')
    await writeConfigFile(customConfig, makeConfig({
      certDir,
      dataDir: customData,
      serverUrl: mock.url,
      privateKeyMode: '0640',
      certMode: '0644',
      certificates: [
        { id: CERT_ID, install_path: localDir },
      ],
    }))
    const custom = await executePull({ config: customConfig })
    expect(custom.ok).toBe(true)
    expect(custom.certificates[0]?.installPath).toBe(path.resolve(localDir))
    expect(await readFile(path.join(localDir, 'privkey.pem'), 'utf8')).toBe(bundle.files.privateKey)
    expect(await readFile(path.join(localDir, 'fullchain.pem'), 'utf8')).toBe(bundle.files.fullchain)
    expect((await stat(path.join(localDir, 'privkey.pem'))).mode & 0o777).toBe(0o640)
    expect((await stat(path.join(localDir, 'cert.pem'))).mode & 0o777).toBe(0o644)
    expect((await stat(path.join(localDir, 'chain.pem'))).mode & 0o777).toBe(0o644)
    expect((await stat(path.join(localDir, 'fullchain.pem'))).mode & 0o777).toBe(0o644)
    expect(await findTempFiles(localDir)).toEqual([])
  })

  test('rejects a one-byte tamper in each bundle file before overwrite and reports deploy_error', async () => {
    const work = await mkdtemp(path.join(tmpRoot, 'tamper-'))
    const certDir = path.join(work, 'certs')
    const dataDir = path.join(work, 'data')
    const configPath = path.join(work, 'graft.toml')
    bundle = makeBundle(1)
    await writeConfigFile(configPath, makeConfig({
      certDir,
      dataDir,
      serverUrl: mock.url,
    }))
    const initial = await executePull({ config: configPath })
    expect(initial.ok).toBe(true)
    const installDir = path.join(certDir, 'api.example.com')
    const originals = {
      cert: await readFile(path.join(installDir, 'cert.pem'), 'utf8'),
      chain: await readFile(path.join(installDir, 'chain.pem'), 'utf8'),
      fullchain: await readFile(path.join(installDir, 'fullchain.pem'), 'utf8'),
      key: await readFile(path.join(installDir, 'privkey.pem'), 'utf8'),
    }

    const fields: BundleField[] = [
      'certificate',
      'chain',
      'fullchain',
      'privateKey',
    ]
    for (const field of fields) {
      const tampered = cloneBundle(bundle)
      tampered.files[field] = flipOneByte(tampered.files[field])
      tampered.fingerprint = `tampered-${field}`
      tampered.versionId = `ver_bad_${field}`
      tampered.versionNumber = 50
      bundle = tampered
      mock.reset()
      const result = await executePull({ config: configPath })
      expect(result.ok).toBe(false)
      expect(result.certificates[0]?.action).toBe('deploy_error')
      expect(result.certificates[0]?.error).toContain(field)
      // Protocol status is deploy_error. The server records that as host sync
      // state apply_failed and emits the host.apply_failed webhook.
      expect(mock.statusReports).toHaveLength(1)
      const reported = mock.statusReports[0]?.certificates[0]
      expect(reported?.status).toBe('deploy_error')
      expect(reported?.error).toContain('Checksum verification failed')
      expect(reported?.error).toContain(field)
      expect(mock.statusReports[0]?.hooks).toEqual([])
      expect({
        field,
        cert: await readFile(path.join(installDir, 'cert.pem'), 'utf8'),
        chain: await readFile(path.join(installDir, 'chain.pem'), 'utf8'),
        fullchain: await readFile(path.join(installDir, 'fullchain.pem'), 'utf8'),
        key: await readFile(path.join(installDir, 'privkey.pem'), 'utf8'),
      }).toEqual({ field, ...originals })
      expect(await findTempFiles(installDir)).toEqual([])
    }

    bundle = makeBundle(3)
    mock.reset()
    const recovered = await executePull({ config: configPath })
    expect(recovered.ok).toBe(true)
    expect(recovered.certificates[0]?.action).toBe('deployed')
    expect(await readFile(path.join(installDir, 'cert.pem'), 'utf8')).toBe(bundle.files.certificate)
    expect(mock.statusReports[0]?.certificates[0]?.status).toBe('deployed')
    expect(await findTempFiles(installDir)).toEqual([])
  })

  test('dedupes and trims reload hooks', () => {
    expect(mergeHooks(['echo a', '  echo b  ', 'echo a'], ['  echo a  ', '', '   ', 'echo cli']))
      .toEqual(['echo a', 'echo b', 'echo cli'])
  })

  test('runs each distinct hook once when the local rule and --reload-cmd overlap', async () => {
    const work = await mkdtemp(path.join(tmpRoot, 'dedupe-'))
    const counter = path.join(work, 'hits')
    const shared = `echo shared >> ${tomlBasic(counter)}`
    const localOnly = `echo local >> ${tomlBasic(counter)}`
    const cliOnly = `echo cli >> ${tomlBasic(counter)}`
    bundle = makeBundle(4)
    const configPath = path.join(work, 'graft.toml')
    await writeConfigFile(configPath, makeConfig({
      certDir: path.join(work, 'certs'),
      dataDir: path.join(work, 'data'),
      serverUrl: mock.url,
      certificates: [
        {
          id: CERT_ID,
          reload_hooks: [shared, localOnly],
        },
      ],
    }))
    const result = await executePull({
      config: configPath,
      reloadCmd: [shared, cliOnly],
    })
    expect(result.ok).toBe(true)
    expect(result.certificates[0]?.hooks.map(hook => hook.command)).toEqual([
      shared,
      localOnly,
      cliOnly,
    ])
    expect((await readFile(counter, 'utf8')).trim().split('\n')).toEqual(['shared', 'local', 'cli'])
    expect(mock.statusReports[0]?.hooks).toHaveLength(3)
  })

  test('captures stdout and stderr from a failing hook and reports the failure', async () => {
    const work = await mkdtemp(path.join(tmpRoot, 'hook-fail-'))
    bundle = makeBundle(5)
    const configPath = path.join(work, 'graft.toml')
    await writeConfigFile(configPath, makeConfig({
      certDir: path.join(work, 'certs'),
      dataDir: path.join(work, 'data'),
      serverUrl: mock.url,
    }))
    const result = await executePull({
      config: configPath,
      reloadCmd: ['echo hello-out; echo hello-err >&2; exit 7'],
    })
    expect(result.ok).toBe(false)
    expect(result.certificates[0]?.action).toBe('hook_error')
    const hook = result.certificates[0]?.hooks[0]
    expect(hook?.exitCode).toBe(7)
    expect(hook?.stdout).toContain('hello-out')
    expect(hook?.stderr).toContain('hello-err')
    // A non-zero hook is reported on the hook record. The server maps that to
    // sync state apply_failed. The certificate status stays `pulled` because
    // the files were written before the hook ran.
    const reported = mock.statusReports[0]
    expect(reported?.certificates[0]?.status).toBe('pulled')
    expect(reported?.certificates[0]?.error).toContain('7')
    expect(reported?.hooks[0]?.exitCode).toBe(7)
    expect(reported?.hooks[0]?.stdout).toContain('hello-out')
    expect(reported?.hooks[0]?.stderr).toContain('hello-err')
  })

  test('timeout kills the process group, sets timedOut, and reports failure', async () => {
    const work = await mkdtemp(path.join(tmpRoot, 'timeout-'))
    const pidFile = path.join(work, 'child.pid')
    const started = Date.now()
    const direct = await runReloadHook(`sleep 8 & echo $! > ${tomlBasic(pidFile)}; wait`, 350)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(direct.timedOut).toBe(true)
    expect(direct.exitCode).toBe(124)
    expect(direct.stderr).toContain('Hook timed out after 350ms')
    const childPid = Number.parseInt((await readFile(pidFile, 'utf8')).trim(), 10)
    expect(childPid).toBeGreaterThan(1)
    await waitUntil(() => !isProcessAlive(childPid), 1000)
    expect(isProcessAlive(childPid)).toBe(false)

    const quick = await runReloadHook('echo ok-out; echo ok-err >&2', 2000)
    expect(quick.timedOut).toBe(false)
    expect(quick.exitCode).toBe(0)
    expect(quick.stdout).toContain('ok-out')
    expect(quick.stderr).toContain('ok-err')

    const pullPid = path.join(work, 'pull-child.pid')
    bundle = makeBundle(6)
    const configPath = path.join(work, 'graft.toml')
    const certDir = path.join(work, 'certs')
    await writeConfigFile(configPath, makeConfig({
      certDir,
      dataDir: path.join(work, 'data'),
      serverUrl: mock.url,
      reloadTimeout: '400ms',
    }))
    const pullStarted = Date.now()
    const result = await executePull({
      config: configPath,
      reloadCmd: [`sleep 8 & echo $! > ${tomlBasic(pullPid)}; wait`],
    })
    expect(Date.now() - pullStarted).toBeLessThan(3000)
    expect(result.ok).toBe(false)
    expect(result.certificates[0]?.action).toBe('hook_error')
    expect(result.certificates[0]?.hooks[0]?.exitCode).toBe(124)
    expect(result.certificates[0]?.hooks[0]?.stderr).toContain('timed out')
    expect(mock.statusReports[0]?.hooks[0]?.exitCode).toBe(124)
    expect(mock.statusReports[0]?.hooks[0]?.stderr).toContain('timed out')
    expect(mock.statusReports[0]?.certificates[0]?.status).toBe('pulled')
    const pullChild = Number.parseInt((await readFile(pullPid, 'utf8')).trim(), 10)
    expect(pullChild).toBeGreaterThan(1)
    await waitUntil(() => !isProcessAlive(pullChild), 1000)
    expect(isProcessAlive(pullChild)).toBe(false)
    expect(await readFile(path.join(certDir, 'api.example.com', 'cert.pem'), 'utf8'))
      .toBe(bundle.files.certificate)
    expect(await findTempFiles(certDir)).toEqual([])
  })

  test('truncates hook output above 64KB and forwards the capped text', async () => {
    const exact = 64 * 1024
    const exactResult = await runReloadHook(
      `${tomlBasic(process.execPath)} -e 'process.stdout.write("C".repeat(${exact}))'`,
      5000,
    )
    expect(exactResult.exitCode).toBe(0)
    expect(exactResult.timedOut).toBe(false)
    expect(exactResult.stdout).toBe('C'.repeat(exact))
    expect(exactResult.stdout).not.toContain('[truncated]')

    const oversized = 70_000
    const command = `${tomlBasic(process.execPath)} -e 'process.stdout.write("A".repeat(${oversized})); process.stderr.write("B".repeat(${oversized}))'`
    const capped = await runReloadHook(command, 5000)
    const marker = '\n...[truncated]'
    expect(capped.exitCode).toBe(0)
    expect(capped.timedOut).toBe(false)
    expect(capped.stdout.endsWith(marker)).toBe(true)
    expect(capped.stderr.endsWith(marker)).toBe(true)
    expect(Buffer.byteLength(capped.stdout.slice(0, -marker.length))).toBe(OUTPUT_CAP)
    expect(Buffer.byteLength(capped.stderr.slice(0, -marker.length))).toBe(OUTPUT_CAP)
    expect(capped.stdout.startsWith('A'.repeat(32))).toBe(true)
    expect(capped.stderr.startsWith('B'.repeat(32))).toBe(true)
    expect(capped.stdout.length).toBeLessThan(oversized)

    const work = await mkdtemp(path.join(tmpRoot, 'truncate-'))
    bundle = makeBundle(7)
    const configPath = path.join(work, 'graft.toml')
    await writeConfigFile(configPath, makeConfig({
      certDir: path.join(work, 'certs'),
      dataDir: path.join(work, 'data'),
      serverUrl: mock.url,
    }))
    const result = await executePull({
      config: configPath,
      reloadCmd: [command],
    })
    expect(result.ok).toBe(true)
    const reported = mock.statusReports[0]?.hooks[0]?.stdout ?? ''
    expect(reported.endsWith(marker)).toBe(true)
    expect(reported.length).toBeLessThan(oversized)
    expect(mock.statusReports[0]?.hooks[0]?.stderr.endsWith(marker)).toBe(true)
  })
})

describe('duration parsing and scheduler generation', () => {
  test('parses valid durations and rejects empty, zero, negative, and junk', () => {
    expect(parseDurationMs('30s')).toBe(30_000)
    expect(parseDurationMs('5m')).toBe(300_000)
    expect(parseDurationMs('1h')).toBe(3_600_000)
    expect(parseDurationMs('2d')).toBe(172_800_000)
    expect(parseDurationMs(' 30s ')).toBe(30_000)
    expect(isValidDuration('2d')).toBe(true)
    expect(isValidDuration('30s')).toBe(true)

    for (const input of ['0s', '-5m', 'abc', '', '0']) {
      expect(isValidDuration(input)).toBe(false)
      expect(() => parseDurationMs(input)).toThrow()
    }

    expect(parseIntervalSeconds('300')).toBe(300)
    expect(parseIntervalSeconds(300)).toBe(300)
    expect(parseIntervalSeconds('5m')).toBe(300)
    expect(parseIntervalSeconds('2d')).toBe(172_800)
    expect(() => parseIntervalSeconds(0)).toThrow()
    expect(() => parseIntervalSeconds(-5)).toThrow()
  })

  test('generates systemd, cron, and XML-escaped launchd schedules', () => {
    const systemd = generateSystemdUnits({
      interval: '5m',
      binary: '/usr/local/bin/graft',
      config: '/etc/graft/graft.toml',
    })
    expect(systemd.service).toContain('ExecStart=/usr/local/bin/graft pull --config /etc/graft/graft.toml')
    expect(systemd.timer).toContain('OnUnitActiveSec=5m')
    expect(generateSystemdUnits({
      interval: '1h',
      binary: '/bin/graft',
      config: '/cfg',
    }).timer).toContain('OnUnitActiveSec=1h')
    expect(generateSystemdUnits({
      interval: '2d',
      binary: '/bin/graft',
      config: '/cfg',
    }).timer).toContain('OnUnitActiveSec=2d')

    expect(generateCronLine({
      interval: '5m',
      binary: '/usr/local/bin/graft',
      config: '/etc/graft/graft.toml',
    })).toBe('*/5 * * * * /usr/local/bin/graft pull --config /etc/graft/graft.toml >> /var/log/graft.log 2>&1')
    expect(generateCronLine({ interval: '1h', binary: '/bin/graft', config: '/cfg' })).toContain('0 * * * * ')
    expect(generateCronLine({ interval: '2d', binary: '/bin/graft', config: '/cfg' })).toContain('0 0 */2 * * ')

    const plist = generateLaunchdPlist({
      interval: '5m',
      binary: '/opt/graft & co',
      config: '/etc/graft/<a>"b"&\'c\'',
    })
    expect(plist).toContain('<integer>300</integer>')
    expect(plist).toContain('<string>/opt/graft &amp; co</string>')
    expect(plist).toContain('<string>/etc/graft/&lt;a&gt;&quot;b&quot;&amp;&apos;c&apos;</string>')
    expect(plist).not.toContain('<string>/opt/graft & co</string>')
    expect(plist).not.toContain('<a>')
    expect(generateLaunchdPlist({
      interval: '300',
      binary: '/bin/graft',
      config: '/cfg',
    })).toContain('<integer>300</integer>')
    expect(generateLaunchdPlist({
      interval: '2d',
      binary: '/bin/graft',
      config: '/cfg',
    })).toContain('<integer>172800</integer>')

    for (const interval of ['0s', '-5m', 'abc']) {
      const options = { interval, binary: '/bin/graft', config: '/cfg' }
      expect(() => generateSystemdUnits(options)).toThrow()
      expect(() => generateCronLine(options)).toThrow()
      expect(() => generateLaunchdPlist(options)).toThrow()
    }
  })
})

describe('Windows task generation', () => {
  const binary = 'C:\\Program Files\\graft\\graft.exe'
  const config = 'C:\\Program Data\\graft\\graft.toml'

  test('quotes paths with spaces for PowerShell and schtasks', () => {
    const task = generateWindowsTaskCommand({ interval: '5m', binary, config })
    expect(task.powershell).toContain(`-Execute '${binary}'`)
    expect(task.powershell).toContain(`-Argument 'pull --config "${config}"'`)
    expect(task.powershell).toContain('New-TimeSpan -Minutes 5')
    expect(task.schtasks).toContain(`/TR "\\"${binary}\\" pull --config \\"${config}\\""`)
    expect(task.schtasks).toContain('/SC MINUTE /MO 5')
  })

  test('escapes single quotes and omits schtasks for cmd.exe metacharacters', () => {
    const quoted = generateWindowsTaskCommand({ interval: '5m', binary, config: 'C:\\O\'Brien\\graft.toml' })
    expect(quoted.powershell).toContain('"C:\\O\'\'Brien\\graft.toml"')
    const unsafe = generateWindowsTaskCommand({ interval: '5m', binary, config: 'C:\\a&b\\graft.toml' })
    expect(unsafe.schtasks).toBeNull()
    expect(unsafe.powershell).toContain('C:\\a&b\\graft.toml')
  })

  test('converts intervals and rejects unusable input', () => {
    const short = generateWindowsTaskCommand({ interval: '10s', binary, config })
    expect(short.powershell).toContain('New-TimeSpan -Minutes 1')
    const daily = generateWindowsTaskCommand({ interval: '2d', binary, config })
    expect(daily.powershell).toContain('New-TimeSpan -Minutes 2880')
    expect(daily.schtasks).toContain('/SC DAILY /MO 2')
    expect(() => generateWindowsTaskCommand({ interval: '32d', binary, config })).toThrow('31 days')
    expect(() => generateWindowsTaskCommand({ interval: 'junk', binary, config })).toThrow()
    expect(() => generateWindowsTaskCommand({ interval: '5m', binary, config: 'C:\\a"b' })).toThrow('quotes')
  })

  test('install windows prints the task commands', async () => {
    const result = await runCli([
      'install',
      'windows',
      '--interval',
      '300',
    ])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('Register-ScheduledTask')
    expect(result.stdout).toContain('schtasks /Create')
    expect(result.stdout).toContain('New-TimeSpan -Minutes 5')
  })
})

describe('config, token files, and doctor', () => {
  test('loads a trimmed token file, reports a missing or empty file, and prefers an inline token', async () => {
    const dir = await mkdtemp(path.join(tmpRoot, 'token-'))
    const tokenFile = path.join(dir, 'host.token')
    await writeFile(tokenFile, '\n  gft_hst_from_file \t\n')
    const fromFile = makeConfig({
      certDir: dir,
      tokenFile,
    })
    delete fromFile.token
    expect(await resolveAuthToken(fromFile)).toBe('gft_hst_from_file')

    const missing = makeConfig({
      certDir: dir,
      tokenFile: path.join(dir, 'missing.token'),
    })
    delete missing.token
    const missingPath = path.resolve(missing.token_file ?? '')
    await expect(resolveAuthToken(missing)).rejects.toThrow(`Token file not found at ${missingPath}`)

    const emptyFile = path.join(dir, 'empty.token')
    await writeFile(emptyFile, ' \n\t')
    const empty = makeConfig({ certDir: dir, tokenFile: emptyFile })
    delete empty.token
    await expect(resolveAuthToken(empty)).rejects.toThrow('is empty')

    const both = makeConfig({
      certDir: dir,
      token: '  gft_hst_inline  ',
      tokenFile: path.join(dir, 'missing.token'),
    })
    expect(await resolveAuthToken(both)).toBe('gft_hst_inline')
  })

  test('rejects invalid TOML, a missing token, a bad server URL, a bad mode, and non-positive durations', () => {
    expect(() => parseConfigToml('this is not toml')).toThrow(/Invalid TOML/)
    expect(() => parseConfigToml('server_url = "http://127.0.0.1:9"\n')).toThrow(/token_file/)
    expect(() => parseConfigToml('server_url = "not a url"\ntoken = "abc"\n')).toThrow(/Invalid URL/)
    expect(() => parseConfigToml([
      'server_url = "http://127.0.0.1:9"',
      'token = "abc"',
      '[defaults]',
      'private_key_mode = "999"',
      '',
    ].join('\n'))).toThrow(/octal file mode/)
    expect(() => parseConfigToml('server_url = "http://127.0.0.1:9"\ntoken = "abc"\npoll_interval = "0s"\n')).toThrow(/positive duration/)
    expect(() => parseConfigToml('server_url = "http://127.0.0.1:9"\ntoken = "abc"\npoll_interval = "-5m"\n')).toThrow(/positive duration/)
    expect(() => parseConfigToml('server_url = "http://127.0.0.1:9"\ntoken = "abc"\npoll_interval = "abc"\n')).toThrow(/positive duration/)

    const accepted = parseConfigToml('server_url = "http://127.0.0.1:9"\ntoken = "abc"\npoll_interval = "2d"\n')
    expect(accepted.poll_interval).toBe('2d')

    expect(parseOctalMode('0640')).toBe(0o640)
    expect(parseOctalMode('0600')).toBe(0o600)
    expect(parseOctalMode('644')).toBe(0o644)
    for (const mode of ['999', '0899', '0999', '0o600', '64']) {
      expect(() => parseOctalMode(mode)).toThrow(/Invalid file mode/)
    }
  })

  test('doctor distinguishes a reachable server, a bad token, an unreachable server, and a bad config', async () => {
    const work = await mkdtemp(path.join(tmpRoot, 'doctor-'))
    const bundle = makeBundle(1)
    const mock = startMock(() => bundle)
    try {
      const home = await mkdtemp(path.join(work, 'home-'))
      const tokenFile = path.join(home, 'tokens', 'host')
      await mkdir(path.dirname(tokenFile), { recursive: true })
      await writeFile(tokenFile, `\n  ${HOST_TOKEN} \t\n`)
      const validConfig = path.join(work, 'valid.toml')
      await writeConfigFile(validConfig, makeConfig({
        certDir: path.join(work, 'certs'),
        dataDir: path.join(work, 'data'),
        serverUrl: mock.url,
        tokenFile: '~/tokens/host',
      }))
      const valid = await runCli(['doctor', '--config', validConfig], { HOME: home })
      expect(valid.exitCode).toBe(0)
      expect(valid.stdout).toContain('[PASS] Config syntax')
      expect(valid.stdout).toContain('[PASS] Server health')
      expect(valid.stdout).toContain('[PASS] Agent authentication')
      expect(valid.stdout).toContain('[PASS] Host token')

      const badTokenConfig = path.join(work, 'bad-token.toml')
      await writeConfigFile(badTokenConfig, makeConfig({
        certDir: path.join(work, 'certs'),
        dataDir: path.join(work, 'data'),
        serverUrl: mock.url,
        token: 'gft_hst_wrong_token_value',
      }))
      const badToken = await runCli(['doctor', '--config', badTokenConfig])
      expect(badToken.exitCode).toBe(1)
      expect(badToken.stdout).toContain('[PASS] Server health')
      expect(badToken.stdout).toContain('[FAIL] Agent authentication')
      expect(badToken.stdout).toContain('Invalid host token')

      const probe = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch() {
          return new Response('no')
        },
      })
      const closedPort = probe.port
      probe.stop(true)
      const downConfig = path.join(work, 'down.toml')
      await writeConfigFile(downConfig, makeConfig({
        certDir: path.join(work, 'certs'),
        dataDir: path.join(work, 'data'),
        serverUrl: `http://127.0.0.1:${closedPort}`,
      }))
      const down = await runCli(['doctor', '--config', downConfig])
      expect(down.exitCode).toBe(1)
      expect(down.stdout).toContain('[FAIL] Server health')
      expect(down.stdout).toContain('Unable to reach')

      const missingToken = path.join(work, 'missing-token.toml')
      const missingConfig = makeConfig({
        certDir: path.join(work, 'certs'),
        dataDir: path.join(work, 'data'),
        serverUrl: mock.url,
        tokenFile: path.join(work, 'no-such-token'),
      })
      delete missingConfig.token
      await writeConfigFile(missingToken, missingConfig)
      const missing = await runCli(['doctor', '--config', missingToken])
      expect(missing.exitCode).toBe(1)
      expect(missing.stdout).toContain('[FAIL] Host token')
      expect(missing.stdout).toContain('Token file not found')

      const cases = [
        { name: 'toml', body: 'this is not toml =\n', detail: 'Invalid TOML' },
        { name: 'token', body: 'server_url = "http://127.0.0.1:9"\n', detail: 'token_file' },
        { name: 'url', body: 'server_url = "not a url"\ntoken = "abc"\n', detail: 'Invalid URL' },
        {
          name: 'mode',
          body: 'server_url = "http://127.0.0.1:9"\ntoken = "abc"\n[defaults]\nprivate_key_mode = "999"\n',
          detail: 'octal file mode',
        },
      ]
      const results = await Promise.all(cases.map(async (entry) => {
        const configPath = path.join(work, `${entry.name}.toml`)
        await writeFile(configPath, entry.body)
        const res = await runCli(['doctor', '--config', configPath])
        return { ...entry, res }
      }))
      for (const entry of results) {
        expect(entry.res.exitCode).toBe(1)
        expect(entry.res.stdout).toContain('[FAIL] Config syntax')
        expect(entry.res.stdout).toContain(entry.detail)
      }
    }
    finally {
      mock.stop()
    }
  })
})

describe('daemon edge cases', () => {
  let mock: MockAgent
  let bundle: AgentBundleResponse
  let configPath: string
  let certDir: string

  beforeAll(async () => {
    bundle = makeBundle(1)
    mock = startMock(() => bundle)
    const work = await mkdtemp(path.join(tmpRoot, 'daemon-'))
    certDir = path.join(work, 'certs')
    configPath = path.join(work, 'graft.toml')
    await writeConfigFile(configPath, makeConfig({
      certDir,
      dataDir: path.join(work, 'data'),
      serverUrl: mock.url,
      pollInterval: '1h',
    }))
  })

  afterAll(() => {
    mock.stop()
  })

  beforeEach(() => {
    mock.releaseGate()
    mock.closeSse()
    mock.reset()
    mock.sseMode = 'stay'
    bundle = makeBundle(1)
  })

  test('coalesces a burst of SSE sync events into a single trailing pull', async () => {
    mock.armGate()
    const ac = new AbortController()
    const done = runDaemonCommand({
      config: configPath,
      interval: '1h',
      signal: ac.signal,
    })
    try {
      await trackUnhandled(async () => {
        await waitUntil(() => mock.bundleRequests >= 1 && mock.openSse >= 1)
        for (let i = 0; i < 8; i += 1) {
          mock.emitSync()
        }
        await Bun.sleep(300)
        expect(mock.bundleRequests).toBe(1)
        mock.releaseGate()
        await waitUntil(() => mock.bundleRequests >= 2 && mock.statusReports.length >= 2)
        await Bun.sleep(400)
        expect(mock.bundleRequests).toBe(2)
        expect(mock.statusReports).toHaveLength(2)
        mock.releaseGate()
        ac.abort()
        await done
      })
    }
    finally {
      mock.releaseGate()
      ac.abort()
      await done
    }
  }, 15_000)

  test('reconnects after the server closes the SSE stream mid-flight', async () => {
    mock.sseMode = 'close-first'
    const ac = new AbortController()
    const sigintBefore = process.listenerCount('SIGINT')
    const sigtermBefore = process.listenerCount('SIGTERM')
    const done = runDaemonCommand({
      config: configPath,
      interval: '1h',
      signal: ac.signal,
    })
    try {
      await trackUnhandled(async () => {
        await waitUntil(() => mock.sseConnections >= 2, 4000)
        expect(mock.sseConnections).toBeGreaterThanOrEqual(2)
        mock.closeSse()
        await Bun.sleep(40)
        const started = Date.now()
        ac.abort()
        await done
        expect(Date.now() - started).toBeLessThan(1500)
      })
    }
    finally {
      ac.abort()
      await done
    }
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore)
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore)
  }, 15_000)

  test('--no-push polls for updates without opening /events', async () => {
    const ac = new AbortController()
    bundle = makeBundle(11)
    const done = runDaemonCommand({
      config: configPath,
      interval: '300ms',
      push: false,
      signal: ac.signal,
    })
    try {
      await trackUnhandled(async () => {
        const certPath = path.join(certDir, 'api.example.com', 'cert.pem')
        await waitUntil(async () => {
          const body = await readFile(certPath, 'utf8').catch(() => '')
          return body === bundle.files.certificate
        })
        expect(mock.sseConnections).toBe(0)
        const next = makeBundle(12)
        bundle = next
        await waitUntil(async () => {
          const body = await readFile(certPath, 'utf8').catch(() => '')
          return body === next.files.certificate && mock.statusReports.length >= 2
        })
        expect(mock.sseConnections).toBe(0)
        expect(mock.statusReports.length).toBeGreaterThanOrEqual(2)
      })
    }
    finally {
      ac.abort()
      await done
    }
  }, 15_000)

  test('shuts down on an already-aborted signal and on SIGTERM without an unhandled rejection', async () => {
    const beforeBundles = mock.bundleRequests
    const aborted = new AbortController()
    aborted.abort()
    await runDaemonCommand({
      config: configPath,
      interval: '1h',
      signal: aborted.signal,
    })
    expect(mock.bundleRequests).toBe(beforeBundles)

    const work = await mkdtemp(path.join(tmpRoot, 'daemon-signal-'))
    const signalConfig = path.join(work, 'graft.toml')
    await writeConfigFile(signalConfig, makeConfig({
      certDir: path.join(work, 'certs'),
      dataDir: path.join(work, 'data'),
      serverUrl: mock.url,
      pollInterval: '1h',
    }))
    const seen = mock.statusReports.length
    const proc = Bun.spawn([
      process.execPath,
      CLI_ENTRY,
      'daemon',
      '--config',
      signalConfig,
      '--interval',
      '1h',
      '--no-push',
    ], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    try {
      await waitUntil(() => mock.statusReports.length > seen)
    }
    finally {
      proc.kill('SIGTERM')
    }
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    expect(exitCode).toBe(0)
    expect(stdout).toContain('shutting down')
    expect(stderr).not.toMatch(/unhandledRejection|UnhandledPromise/i)
  }, 15_000)
})
