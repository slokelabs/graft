import type { AgentBundleResponse, AgentStatusReport } from '@graft/contract'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { executePull } from '../src/commands/pull'
import { executeStatus } from '../src/commands/status'
import { parseConfigToml, serializeConfig } from '../src/config'
import { resolveGroupId, sha256Hex } from '../src/deploy'
import { planTargets, selectByDomain, selectGrants } from '../src/targets'

const CLI_ENTRY = path.resolve(import.meta.dir, '../src/index.ts')
const HOST_TOKEN = 'gft_hst_install_cert_token_abcdef'
const ENROLL_TOKEN = 'gft_enr_install_cert_token_abcdef'

const WILDCARD = {
  certificateId: 'cert_wild',
  commonName: '*.example.com',
  subjectAltNames: ['*.example.com', 'example.com'],
}
const OTHER = {
  certificateId: 'cert_other',
  commonName: 'www.other.test',
  subjectAltNames: ['www.other.test'],
}
const EXACT = {
  certificateId: 'cert_exact',
  commonName: 'api.example.com',
  subjectAltNames: ['api.example.com'],
}

type Identity = typeof WILDCARD

function makeBundle(identity: Identity, version: number): AgentBundleResponse {
  const certificate = `LEAF ${identity.certificateId} V${version}\n`
  const chain = `CHAIN V${version}\n`
  const fullchain = `${certificate}${chain}`
  const privateKey = `KEY ${identity.certificateId} V${version}\n`
  return {
    ...identity,
    versionId: `ver_${version}`,
    versionNumber: version,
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

let tmpRoot: string
let server: ReturnType<typeof Bun.serve>
let serverUrl: string
let bundles: AgentBundleResponse[] = []
let reports: AgentStatusReport[] = []
let enrollments = 0

function manifest() {
  return {
    host: { id: 'host_1', name: 'web' },
    checkinIntervalSeconds: 300,
    certificates: bundles.map(({ files: _files, checksums: _checksums, serial: _serial, ...entry }) => ({
      ...entry,
      name: entry.commonName,
    })),
  }
}

beforeAll(async () => {
  tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'graft-cli-install-'))
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const { pathname } = new URL(req.url)
      const auth = req.headers.get('authorization')
      if (pathname === '/api/v1/agent/enroll' && auth === `Bearer ${ENROLL_TOKEN}`) {
        enrollments += 1
        return Response.json({
          ...manifest(),
          hostToken: HOST_TOKEN,
        })
      }
      if (auth !== `Bearer ${HOST_TOKEN}`) {
        return Response.json({
          error: { code: 'UNAUTHORIZED', message: 'Invalid token' },
        }, { status: 401 })
      }
      if (pathname === '/api/v1/agent/config') {
        return Response.json(manifest())
      }
      if (pathname === '/api/v1/agent/status') {
        reports.push(await req.json() as AgentStatusReport)
        return Response.json({ ok: true })
      }
      const bundle = bundles.find(b => pathname === `/api/v1/agent/certificates/${b.certificateId}/bundle`)
      if (!bundle) {
        return new Response('missing', { status: 404 })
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
})

beforeEach(() => {
  bundles = [
    makeBundle(WILDCARD, 1),
    makeBundle(OTHER, 1),
  ]
  reports = []
  enrollments = 0
})

async function runCli(args: string[], home: string) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home }
  delete env.GRAFT_CONFIG
  const proc = Bun.spawn([process.execPath, CLI_ENTRY, ...args], { stdout: 'pipe', stderr: 'pipe', env })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { exitCode, stdout, stderr }
}

async function setup(extraToml: string[] = []) {
  const work = await mkdtemp(path.join(tmpRoot, 'case-'))
  const configPath = path.join(work, 'graft.toml')
  const tokenFile = path.join(work, 'host.token')
  await writeFile(tokenFile, HOST_TOKEN)
  await writeFile(configPath, [
    `server_url = "${serverUrl}"`,
    `token_file = "${tokenFile}"`,
    `data_dir = "${path.join(work, 'data')}"`,
    '[defaults]',
    `cert_dir = "${path.join(work, 'certs')}"`,
    ...extraToml,
    '',
  ].join('\n'))
  return { work, configPath, tokenFile }
}

const modeOf = async (file: string) => (await stat(file)).mode & 0o777
const lines = async (file: string) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).length

describe('domain matching', () => {
  test('prefers exact names and falls back to RFC 6125 coverage', () => {
    const grants = [WILDCARD, EXACT, OTHER]
    expect(selectByDomain(grants, '*.Example.com.')).toEqual([WILDCARD])
    expect(selectByDomain(grants, 'api.example.com')).toEqual([EXACT])
    expect(selectByDomain(grants, 'db.example.com')).toEqual([WILDCARD])
    expect(selectByDomain(grants, 'a.b.example.com')).toEqual([])
    expect(selectGrants([WILDCARD, OTHER], { domain: 'api.example.com' })).toEqual([WILDCARD])
    expect(() => selectGrants(grants, { domain: 'nope.test' })).toThrow(/No granted certificate[\s\S]*cert_wild/)
    const twin = { ...WILDCARD, certificateId: 'cert_wild_2' }
    expect(() => selectGrants([WILDCARD, twin], { domain: 'db.example.com' })).toThrow(/ambiguous; pass --cert <id>/)
    expect(() => selectGrants(grants, { id: 'cert_other', domain: 'api.example.com' })).toThrow(/No granted/)
  })

  test('rules need id or domain, round-trip, and conflicting destinations are flagged', () => {
    const base = 'server_url = "http://127.0.0.1:9"\ntoken = "abc"\n'
    expect(() => parseConfigToml(`${base}[[certificates]]\ninstall_path = "/x"\n`)).toThrow(/\[\[certificates\]\] entry needs/)
    const config = parseConfigToml(`${base}[defaults]\ngroup = 33\n[[certificates]]\ndomain = "*.example.com"\nkey_file = "/x/key.pem"\n[[certificates]]\nid = "cert_other"\nkey_file = "/x/key.pem"\n`)
    expect(config.defaults.group).toBe('33')
    expect(parseConfigToml(serializeConfig(config))).toEqual(config)
    const plan = planTargets(config, [WILDCARD, OTHER])
    expect(plan.targets.get('cert_wild')![0]!.conflict).toContain('/x/key.pem')
    expect(plan.targets.get('cert_other')![0]!.privateKeyMode).toBe('0640')
  })
})

describe('acme.sh-style pull', () => {
  test('writes only requested files and runs --reload-cmd only on update or --force', async () => {
    const { work, configPath } = await setup()
    const out = path.join(work, 'out')
    const counter = path.join(work, 'reloads')
    const keyFile = path.join(out, 'key.pem')
    // The hook records the key mode, proving the key exists before it runs.
    const args = [
      'pull',
      '--config',
      configPath,
      '-d',
      '*.example.com',
      '--cert-file',
      path.join(out, 'cert.pem'),
      '--key-file',
      keyFile,
      '--fullchain-file',
      path.join(out, 'full.pem'),
      '--reload-cmd',
      `echo run >> "${counter}"`,
    ]
    const first = await runCli(args, work)
    expect(first.exitCode).toBe(0)
    expect((await readdir(out)).sort()).toEqual(['cert.pem', 'full.pem', 'key.pem'])
    expect(await modeOf(keyFile)).toBe(0o600)
    expect(await modeOf(path.join(out, 'full.pem'))).toBe(0o644)
    expect(await lines(counter)).toBe(1)
    await expect(stat(path.join(work, 'certs'))).rejects.toThrow()

    const second = await runCli(args, work)
    expect(second.stdout).toContain('not_modified')
    expect(await lines(counter)).toBe(1)

    expect((await runCli([...args, '--force'], work)).exitCode).toBe(0)
    expect(await lines(counter)).toBe(2)

    bundles = [
      makeBundle(WILDCARD, 2),
      makeBundle(OTHER, 1),
    ]
    expect((await runCli(args, work)).exitCode).toBe(0)
    expect(await lines(counter)).toBe(3)
    expect(await readFile(keyFile, 'utf8')).toBe(bundles[0]!.files.privateKey)
  })

  test('key is written first: a later failure leaves the key but no certificate', async () => {
    const { work, configPath } = await setup()
    const blocked = path.join(work, 'blocked')
    await mkdir(blocked)
    const keyFile = path.join(work, 'key.pem')
    const result = await executePull({
      config: configPath,
      cert: 'cert_wild',
      keyFile,
      certFile: blocked,
    })
    expect(result.certificates[0]?.action).toBe('deploy_error')
    expect(await readFile(keyFile, 'utf8')).toBe(bundles[0]!.files.privateKey)
    expect(reports[0]?.certificates[0]?.status).toBe('deploy_error')
  })

  test('requires a selector for target flags when several certificates are granted', async () => {
    const { work, configPath } = await setup()
    for (const options of [
      {
        keyFile: path.join(work, 'k'),
      },
      {
        reloadCmd: ['true'],
      },
      { installPath: work },
    ]) {
      await expect(executePull({ config: configPath, ...options })).rejects.toThrow('pass -d <domain> or --cert <id>')
    }
    bundles = [
      makeBundle(WILDCARD, 1),
    ]
    expect((await executePull({
      config: configPath,
      installPath: path.join(work, 'only'),
    })).ok).toBe(true)
  })

  test('overwriting a destination invalidates other cached targets for it', async () => {
    const { work, configPath } = await setup()
    const keyFile = path.join(work, 'shared.pem')
    const pull = (cert: string) => executePull({ config: configPath, cert, keyFile })
    await pull('cert_wild')
    await pull('cert_other')
    expect((await pull('cert_wild')).certificates[0]?.action).toBe('deployed')
  })

  test('runs standalone with --server and --token-file and no graft.toml', async () => {
    const home = await mkdtemp(path.join(tmpRoot, 'home-'))
    const tokenFile = path.join(home, 'token')
    await writeFile(tokenFile, `${HOST_TOKEN}\n`)
    const fullchain = path.join(home, 'tls', 'full.pem')
    const args = [
      'pull',
      '--server',
      serverUrl,
      '--token-file',
      tokenFile,
      '-d',
      'api.example.com',
      '--fullchain-file',
      fullchain,
      '--json',
    ]
    const first = await runCli(args, home)
    expect(first.stderr).toBe('')
    expect(first.exitCode).toBe(0)
    expect(JSON.parse(first.stdout).configPath).toBeNull()
    expect(await readdir(path.dirname(fullchain))).toEqual(['full.pem'])
    const second = await runCli(args, home)
    expect(JSON.parse(second.stdout).certificates[0].action).toBe('not_modified')
  })
})

describe.skipIf(process.platform === 'win32')('local rules', () => {
  test('domain rule with explicit files, numeric group, default 0640 key, and local hooks', async () => {
    const gid = process.getgid!()
    const work = await mkdtemp(path.join(tmpRoot, 'rules-'))
    const keyFile = path.join(work, 'tls', 'key.pem')
    const fullchain = path.join(work, 'tls', 'full.pem')
    const dir = path.join(work, 'dirmode')
    const counter = path.join(work, 'reloads')
    const { configPath } = await setup([
      '[[certificates]]',
      'domain = "api.example.com"',
      `key_file = "${keyFile}"`,
      `fullchain_file = "${fullchain}"`,
      `group = "${gid}"`,
      `reload_hooks = ['echo run >> "${counter}"']`,
      '[[certificates]]',
      'id = "cert_other"',
      `install_path = "${dir}"`,
      `group = ${gid}`,
    ])

    const result = await executePull({ config: configPath })
    expect(result.ok).toBe(true)
    expect((await readdir(path.dirname(keyFile))).sort()).toEqual(['full.pem', 'key.pem'])
    expect(await modeOf(keyFile)).toBe(0o640)
    expect(await modeOf(fullchain)).toBe(0o644)
    expect((await stat(keyFile)).gid).toBe(gid)
    expect(await modeOf(path.dirname(keyFile))).toBe(0o750)
    expect(await modeOf(dir)).toBe(0o750)
    expect(await modeOf(path.join(dir, 'privkey.pem'))).toBe(0o640)
    expect(await lines(counter)).toBe(1)

    await executePull({ config: configPath })
    expect(await lines(counter)).toBe(1)
    const status = await executeStatus({ config: configPath })
    expect(status.certificates.map(row => row.syncState)).toEqual(['in_sync', 'in_sync'])
  })

  test('each matching rule is its own target, and an unmatched rule only warns', async () => {
    const work = await mkdtemp(path.join(tmpRoot, 'multi-'))
    const { configPath } = await setup([
      '[[certificates]]',
      'id = "cert_wild"',
      `key_file = "${path.join(work, 'a.pem')}"`,
      '[[certificates]]',
      'domain = "*.example.com"',
      `key_file = "${path.join(work, 'b.pem')}"`,
      'private_key_mode = "0400"',
      '[[certificates]]',
      'domain = "gone.test"',
    ])
    const result = await executePull({ config: configPath })
    expect(result.ok).toBe(true)
    expect(await modeOf(path.join(work, 'a.pem'))).toBe(0o600)
    expect(await modeOf(path.join(work, 'b.pem'))).toBe(0o400)
    expect(result.warnings.join()).toContain('gone.test')
    expect(reports[0]?.certificates).toHaveLength(2)
  })

  test('resolves groups and rejects unknown ones before writing', async () => {
    expect(resolveGroupId('1234')).toBe(1234)
    expect(resolveGroupId(process.platform === 'darwin'
      ? 'wheel'
      : 'root')).toBe(0)
    expect(() => resolveGroupId('graft-no-such-group')).toThrow('not found')
    const { work, configPath } = await setup()
    const keyFile = path.join(work, 'k.pem')
    const result = await executePull({
      config: configPath,
      cert: 'cert_wild',
      keyFile,
      group: 'graft-no-such-group',
    })
    expect(result.certificates[0]?.error).toContain('not found')
    await expect(stat(keyFile)).rejects.toThrow()
  })
})

describe('enroll --token-file', () => {
  const enroll = (home: string, extra: string[]) =>
    runCli([
      'enroll',
      '--server',
      serverUrl,
      '--token',
      ENROLL_TOKEN,
      ...extra,
    ], home)

  test('writes only the raw 0600 host token', async () => {
    const home = await mkdtemp(path.join(tmpRoot, 'enroll-'))
    const tokenFile = path.join(home, 'state', 'token')
    const res = await enroll(home, ['--token-file', tokenFile])
    expect(res.exitCode).toBe(0)
    expect(await readFile(tokenFile, 'utf8')).toBe(HOST_TOKEN)
    expect(await modeOf(tokenFile)).toBe(0o600)
    expect((await readdir(home)).filter(entry => entry !== '.bun')).toEqual(['state'])
    expect(await readdir(path.dirname(tokenFile))).toEqual(['token'])
    expect(res.stdout).not.toContain(HOST_TOKEN)
    expect(reports).toHaveLength(0)
  })

  test('with --config pulls without rewriting an existing config', async () => {
    const { work, configPath } = await setup()
    const before = await readFile(configPath, 'utf8')
    const tokenFile = path.join(work, 'new.token')
    const res = await enroll(work, [
      '--token-file',
      tokenFile,
      '--config',
      configPath,
    ])
    expect(res.exitCode).toBe(0)
    expect(await readFile(configPath, 'utf8')).toBe(before)
    expect(reports).toHaveLength(1)
  })

  test('does not spend the enrollment token when the token file cannot be written', async () => {
    const home = await mkdtemp(path.join(tmpRoot, 'enroll-bad-'))
    await writeFile(path.join(home, 'file'), '')
    const res = await enroll(home, [
      '--token-file',
      path.join(home, 'file', 'token'),
    ])
    expect(res.exitCode).toBe(1)
    expect(enrollments).toBe(0)
  })
})
