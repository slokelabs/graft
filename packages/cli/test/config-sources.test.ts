import type { AgentBundleResponse, AgentStatusReport } from '@graft/contract'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { executePull } from '../src/commands/pull'
import { isStdinConfigPath, loadConfig, loadConfigWithOverrides, resolveConfigPath, resolveWriteConfigPath } from '../src/config'
import { sha256Hex } from '../src/deploy'

const CLI_ENTRY = path.resolve(import.meta.dir, '../src/index.ts')
const HOST_TOKEN = 'gft_hst_config_sources_token_abcdef'
const CERT_ID = 'cert_sources'
const COMMON_NAME = 'api.example.com'
const GRAFT_ENV = [
  'GRAFT_CONFIG',
  'GRAFT_SERVER',
  'GRAFT_TOKEN',
  'GRAFT_TOKEN_FILE',
  'GRAFT_ENROLL_TOKEN',
]

function makeBundle(): AgentBundleResponse {
  const files = {
    certificate: 'LEAF\n',
    chain: 'CHAIN\n',
    fullchain: 'LEAF\nCHAIN\n',
    privateKey: 'KEY\n',
  }
  return {
    certificateId: CERT_ID,
    commonName: COMMON_NAME,
    subjectAltNames: [COMMON_NAME],
    versionId: 'ver_1',
    versionNumber: 1,
    serial: 'serial-1',
    fingerprint: sha256Hex(files.certificate),
    notBefore: 1_700_000_000_000,
    notAfter: 1_800_000_000_000,
    files,
    checksums: {
      certificate: sha256Hex(files.certificate),
      chain: sha256Hex(files.chain),
      fullchain: sha256Hex(files.fullchain),
      privateKey: sha256Hex(files.privateKey),
    },
  }
}

let tmpRoot: string
let server: ReturnType<typeof Bun.serve>
let serverUrl: string
let requests = 0
const savedEnv = new Map<string, string | undefined>()

beforeAll(async () => {
  for (const name of GRAFT_ENV) {
    savedEnv.set(name, process.env[name])
    delete process.env[name]
  }
  tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'graft-cli-sources-'))
  const bundle = makeBundle()
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      requests += 1
      const { pathname } = new URL(req.url)
      if (pathname === '/health') {
        return Response.json({ ok: true, version: '0.1.0' })
      }
      if (req.headers.get('authorization') !== `Bearer ${HOST_TOKEN}`) {
        return Response.json({
          error: { code: 'UNAUTHORIZED', message: 'Invalid token' },
        }, { status: 401 })
      }
      if (pathname === '/api/v1/agent/config') {
        const { files: _files, checksums: _checksums, serial: _serial, ...entry } = bundle
        return Response.json({
          host: { id: 'host_1', name: 'web' },
          checkinIntervalSeconds: 300,
          certificates: [
            { ...entry, name: COMMON_NAME },
          ],
        })
      }
      if (pathname === '/api/v1/agent/status') {
        await req.json() as AgentStatusReport
        return Response.json({ ok: true })
      }
      if (req.headers.get('if-none-match') === `"${bundle.fingerprint}"`) {
        return new Response(null, { status: 304 })
      }
      return Response.json(bundle)
    },
  })
  serverUrl = `http://127.0.0.1:${server.port}`
})

afterAll(async () => {
  server.stop(true)
  await rm(tmpRoot, { recursive: true, force: true })
  for (const [name, value] of savedEnv) {
    if (value !== undefined) {
      process.env[name] = value
    }
  }
})

beforeEach(() => {
  requests = 0
})

async function workspace() {
  const work = await mkdtemp(path.join(tmpRoot, 'case-'))
  const home = path.join(work, 'home')
  await mkdir(home)
  return {
    work,
    home,
    dataDir: path.join(work, 'data'),
    certDir: path.join(work, 'certs'),
  }
}

type Workspace = Awaited<ReturnType<typeof workspace>>

function toml(ws: Workspace, token = HOST_TOKEN): string {
  return [
    `server_url = "${serverUrl}"`,
    `token = "${token}"`,
    `data_dir = "${ws.dataDir}"`,
    '[defaults]',
    `cert_dir = "${ws.certDir}"`,
    '',
  ].join('\n')
}

function spawnCli(args: string[], home: string, options: { stdin?: string, env?: Record<string, string> } = {}) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home }
  for (const name of GRAFT_ENV) {
    delete env[name]
  }
  return Bun.spawn([process.execPath, CLI_ENTRY, ...args], {
    stdin: new TextEncoder().encode(options.stdin ?? ''),
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...env,
      ...options.env,
    },
  })
}

async function runCli(...params: Parameters<typeof spawnCli>) {
  const proc = spawnCli(...params)
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { exitCode, stdout, stderr }
}

const modeOf = async (file: string) => (await stat(file)).mode & 0o777

describe('--config - (stdin)', () => {
  test('resolves "-" for reading, rejects it for writing, and rejects empty input', async () => {
    expect(isStdinConfigPath(' - ')).toBe(true)
    expect(isStdinConfigPath('./-')).toBe(false)
    expect(resolveConfigPath(' - ')).toBe('-')
    expect(() => resolveWriteConfigPath('-')).toThrow('Cannot write configuration to stdin ("-")')
    process.env.GRAFT_CONFIG = '-'
    try {
      expect(resolveConfigPath()).toBe('-')
      expect(() => resolveWriteConfigPath()).toThrow('Cannot write configuration to stdin')
      expect(resolveWriteConfigPath('/x/graft.toml')).toBe(path.resolve('/x/graft.toml'))
    }
    finally {
      delete process.env.GRAFT_CONFIG
    }
    await expect(loadConfig('-', '  \n')).rejects.toThrow('No configuration received on stdin')
  })

  test('config show, doctor, and pull read piped TOML', async () => {
    const ws = await workspace()
    const shown = await runCli(['config', 'show', '--config', '-'], ws.home, {
      stdin: toml(ws),
    })
    expect(shown.exitCode).toBe(0)
    expect(shown.stdout).toContain('# Config path: -')
    expect(shown.stdout).toContain(serverUrl)
    expect(shown.stdout).not.toContain(HOST_TOKEN)

    const doctor = await runCli(['doctor', '--config', '-'], ws.home, {
      stdin: toml(ws),
    })
    expect(doctor.stdout).toContain('[PASS] Config permissions: Loaded from stdin')
    expect(doctor.exitCode).toBe(0)

    const pulled = await runCli(['pull', '--config', '-', '--json'], ws.home, {
      stdin: toml(ws),
    })
    expect(pulled.exitCode).toBe(0)
    expect(JSON.parse(pulled.stdout)).toMatchObject({ ok: true, configPath: '-' })
    expect(await readFile(path.join(ws.certDir, COMMON_NAME, 'privkey.pem'), 'utf8')).toBe('KEY\n')

    const viaEnv = await runCli(['status', '--json'], ws.home, {
      stdin: toml(ws),
      env: { GRAFT_CONFIG: '-' },
    })
    expect(JSON.parse(viaEnv.stdout)).toMatchObject({ configPath: '-', serverReachable: true })

    const empty = await runCli(['pull', '--config', '-'], ws.home)
    expect(empty.exitCode).toBe(1)
    expect(empty.stderr).toContain('No configuration received on stdin')
  })

  test('commands that write the config refuse stdin before contacting the server', async () => {
    const ws = await workspace()
    for (const args of [
      ['config', 'init', '--config', '-'],
      [
        'enroll',
        '--server',
        serverUrl,
        '--token',
        'gft_enr_x',
        '--config',
        '-',
      ],
      [
        'register',
        '--server',
        serverUrl,
        '--token',
        HOST_TOKEN,
        '--config',
        '-',
      ],
    ]) {
      const result = await runCli(args, ws.home)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('Cannot write configuration to stdin')
    }
    expect(requests).toBe(0)
    expect((await readdir(ws.home)).filter(entry => entry !== '.bun')).toEqual([])
  })

  test('daemon reads stdin once and keeps pulling', async () => {
    const ws = await workspace()
    const proc = spawnCli([
      'daemon',
      '--config',
      '-',
      '--no-push',
      '--interval',
      '100ms',
    ], ws.home, {
      stdin: toml(ws),
    })
    let output = ''
    try {
      const decoder = new TextDecoder()
      for await (const chunk of proc.stdout) {
        output += decoder.decode(chunk, { stream: true })
        if (output.split(': not_modified').length > 2) {
          proc.kill('SIGTERM')
          break
        }
      }
      expect(await proc.exited).toBe(0)
    }
    finally {
      proc.kill('SIGKILL')
    }
    expect(output).toContain(': deployed')
    expect(await new Response(proc.stderr).text()).toBe('')
  }, 20_000)
})

describe('flags and environment overrides', () => {
  const flags = (ws: Workspace) => [
    '--data-dir',
    ws.dataDir,
    '--cert-dir',
    ws.certDir,
    '--reload-timeout',
    '5s',
  ]

  for (const source of ['flags', 'environment'] as const) {
    test(`pull, status, and doctor work without a config file using ${source}`, async () => {
      const ws = await workspace()
      const args = source === 'flags'
        ? [
            '--server',
            serverUrl,
            '--token',
            HOST_TOKEN,
            ...flags(ws),
          ]
        : flags(ws)
      const env: Record<string, string> = source === 'environment'
        ? { GRAFT_SERVER: serverUrl, GRAFT_TOKEN: HOST_TOKEN }
        : {}

      const pulled = await runCli(['pull', '--json', ...args], ws.home, { env })
      expect(pulled.exitCode).toBe(0)
      expect(JSON.parse(pulled.stdout)).toMatchObject({ ok: true, configPath: null })
      expect(existsSync(path.join(ws.dataDir, 'state.json'))).toBe(true)
      expect(existsSync(path.join(ws.certDir, COMMON_NAME, 'cert.pem'))).toBe(true)

      const status = await runCli(['status', '--json', ...args], ws.home, { env })
      expect(JSON.parse(status.stdout)).toMatchObject({
        configPath: null,
        serverReachable: true,
        certificates: [
          { syncState: 'in_sync' },
        ],
      })

      const doctor = await runCli(['doctor', ...args], ws.home, { env })
      expect(doctor.stdout).toContain('[PASS] Config permissions: No config file in use')
      expect(doctor.exitCode).toBe(0)
      expect((await readdir(ws.home)).filter(entry => entry !== '.bun')).toEqual([])
    })
  }

  test('CLI auth flags replace both file settings and beat the environment', async () => {
    const ws = await workspace()
    const configPath = path.join(ws.work, 'graft.toml')
    const tokenFile = path.join(ws.work, 'token')
    await writeFile(configPath, toml(ws))

    const withFile = await loadConfigWithOverrides({ config: configPath, tokenFile })
    expect(withFile.config.token).toBeUndefined()
    expect(withFile.config.token_file).toBe(tokenFile)

    await writeFile(configPath, toml(ws).replace(`token = "${HOST_TOKEN}"`, `token_file = "${tokenFile}"`))
    const withToken = await loadConfigWithOverrides({ config: configPath, token: 'inline', reloadTimeout: '7s' })
    expect(withToken.config).toMatchObject({ token: 'inline', reload_timeout: '7s', data_dir: ws.dataDir })
    expect(withToken.config.token_file).toBeUndefined()
    expect(withToken.fileHasToken).toBe(false)

    process.env.GRAFT_SERVER = serverUrl
    process.env.GRAFT_TOKEN = 'from-env'
    try {
      const flagWins = await loadConfigWithOverrides({ tokenFile })
      expect(flagWins.path).toBeNull()
      expect(flagWins.config.token).toBeUndefined()
      expect(flagWins.config.token_file).toBe(tokenFile)
      // An explicit config is not overridden by the environment.
      const explicit = await loadConfigWithOverrides({ config: configPath })
      expect(explicit.config.token).toBeUndefined()
    }
    finally {
      delete process.env.GRAFT_SERVER
      delete process.env.GRAFT_TOKEN
    }

    await expect(loadConfigWithOverrides({ config: configPath, reloadTimeout: 'soon' })).rejects.toThrow('duration')
  })
})

describe.skipIf(process.platform === 'win32')('parent directory traversal with a group', () => {
  async function graftTree(group: boolean, extra: (certDir: string) => string[] = () => []) {
    const ws = await workspace()
    const graftDir = path.join(ws.work, 'graft')
    const certDir = path.join(graftDir, 'certs')
    await mkdir(certDir, { recursive: true })
    const configPath = path.join(graftDir, 'graft.toml')
    const tokenFile = path.join(graftDir, 'token')
    await writeFile(tokenFile, HOST_TOKEN)
    await writeFile(configPath, [
      `server_url = "${serverUrl}"`,
      `token_file = "${tokenFile}"`,
      `data_dir = "${ws.dataDir}"`,
      '[defaults]',
      `cert_dir = "${certDir}"`,
      ...(group
        ? [`group = "${process.getgid!()}"`]
        : []),
      ...extra(certDir),
      '',
    ].join('\n'))
    await chmod(configPath, 0o600)
    await chmod(tokenFile, 0o600)
    await chmod(certDir, 0o700)
    await chmod(graftDir, 0o700)
    return {
      ws,
      graftDir,
      certDir,
      configPath,
      tokenFile,
    }
  }

  async function pullWithStrictUmask(configPath: string) {
    const previous = process.umask(0o077)
    try {
      const result = await executePull({ config: configPath })
      expect(result.ok).toBe(true)
    }
    finally {
      process.umask(previous)
    }
  }

  test('opens cert_dir and its graft parent without weakening secrets', async () => {
    const tree = await graftTree(true)
    await pullWithStrictUmask(tree.configPath)
    const leaf = path.join(tree.certDir, COMMON_NAME)
    expect(await modeOf(tree.certDir)).toBe(0o755)
    expect(await modeOf(tree.graftDir)).toBe(0o755)
    expect(await modeOf(leaf)).toBe(0o750)
    expect(await modeOf(path.join(leaf, 'privkey.pem'))).toBe(0o640)
    expect(await modeOf(tree.configPath)).toBe(0o600)
    expect(await modeOf(tree.tokenFile)).toBe(0o600)
    // Nothing above the graft directory is touched.
    expect(await modeOf(tree.ws.work)).toBe(0o700)
  })

  test('opens existing and new directories on the way to explicit files', async () => {
    const tree = await graftTree(true, certDir => [
      '[[certificates]]',
      `id = "${CERT_ID}"`,
      `key_file = "${path.join(certDir, 'a', 'b', 'key.pem')}"`,
    ])
    const middle = path.join(tree.certDir, 'a')
    await mkdir(middle)
    await chmod(middle, 0o700)
    await pullWithStrictUmask(tree.configPath)
    expect(await modeOf(tree.certDir)).toBe(0o755)
    expect(await modeOf(middle)).toBe(0o755)
    expect(await modeOf(path.join(middle, 'b'))).toBe(0o750)
    expect(await modeOf(path.join(middle, 'b', 'key.pem'))).toBe(0o640)
  })

  test('leaves parents alone without a group', async () => {
    const tree = await graftTree(false)
    await pullWithStrictUmask(tree.configPath)
    expect(await modeOf(tree.certDir)).toBe(0o700)
    expect(await modeOf(tree.graftDir)).toBe(0o700)
  })
})
