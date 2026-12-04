import type {
  AgentBundleResponse,
  AgentConfigResponse,
  AgentEnrollRequest,
  AgentEnrollResponse,
  AgentStatusReport,
} from '@graft/contract'
import { appendFile, chmod, mkdtemp, readFile, rm, stat, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { AgentClient } from '../src/client'
import { sha256Hex } from '../src/deploy'
import { AGENT_VERSION } from '../src/version'

const CLI_ENTRY = path.resolve(import.meta.dir, '../src/index.ts')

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

const ENROLL_TOKEN = 'gft_enr_test_enrollment_token_123456'
const HOST_TOKEN = 'gft_hst_test_persistent_host_token_abcdef'
const CERT_ID = 'cert_edge_01'

function makePemBundle(versionNumber: number, corruptChecksum = false): AgentBundleResponse {
  const certificate = `-----BEGIN CERTIFICATE-----\nLEAF-CERT-V${versionNumber}\n-----END CERTIFICATE-----\n`
  const chain = `-----BEGIN CERTIFICATE-----\nINTERMEDIATE-CA-V${versionNumber}\n-----END CERTIFICATE-----\n`
  const fullchain = `${certificate}${chain}`
  const privateKey = `-----BEGIN PRIVATE KEY-----\nPRIVATE-KEY-V${versionNumber}\n-----END PRIVATE KEY-----\n`
  const fingerprint = sha256Hex(certificate)

  return {
    certificateId: CERT_ID,
    versionId: `ver_000${versionNumber}`,
    versionNumber,
    commonName: 'api.example.com',
    subjectAltNames: ['api.example.com', '*.api.example.com'],
    serial: `0102030${versionNumber}`,
    fingerprint,
    notBefore: Date.now() - 86400_000,
    notAfter: Date.now() + 89 * 86400_000,
    files: {
      certificate,
      chain,
      fullchain,
      privateKey,
    },
    checksums: {
      certificate: corruptChecksum
        ? '0'.repeat(64)
        : sha256Hex(certificate),
      chain: sha256Hex(chain),
      fullchain: sha256Hex(fullchain),
      privateKey: sha256Hex(privateKey),
    },
  }
}

describe('@graft/cli host agent', () => {
  let tmpRoot: string
  let markerFile: string
  let server: ReturnType<typeof Bun.serve>
  let serverUrl: string

  // Mutable mock server state reset between tests
  let currentBundle: AgentBundleResponse
  let enrollSpent = false
  let lastEnrollBody: AgentEnrollRequest | null = null
  let bundleRequests: Array<{ certId: string, ifNoneMatch: string | null }> = []
  let statusReports: AgentStatusReport[] = []
  let sseRequests = 0
  let splitNextSseFrame = false
  const sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const textEncoder = new TextEncoder()

  function emitSseEvent(event: { type: string, certificateId?: string, reason?: string, timestamp: number }): void {
    const chunk = textEncoder.encode(`data: ${JSON.stringify(event)}\n\n`)
    for (const controller of sseControllers) {
      try {
        controller.enqueue(chunk)
      }
      catch {
        sseControllers.delete(controller)
      }
    }
  }

  beforeAll(async () => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'graft-cli-test-'))
    markerFile = path.join(tmpRoot, 'hook-ran.marker')
    currentBundle = makePemBundle(1)

    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url)
        const auth = req.headers.get('authorization')

        if (req.method === 'GET' && url.pathname === '/health') {
          return Response.json({ ok: true, version: '0.1.0' })
        }

        if (req.method === 'POST' && url.pathname === '/api/v1/agent/enroll') {
          if (auth !== `Bearer ${ENROLL_TOKEN}` || enrollSpent) {
            return Response.json(
              {
                error: { code: 'UNAUTHORIZED', message: 'Invalid or spent enrollment token' },
              },
              { status: 401 },
            )
          }
          enrollSpent = true
          lastEnrollBody = (await req.json()) as AgentEnrollRequest
          const res: AgentEnrollResponse = {
            host: { id: 'host_edge_01', name: 'edge-01' },
            hostToken: HOST_TOKEN,
            checkinIntervalSeconds: 300,
            certificates: [
              {
                certificateId: currentBundle.certificateId,
                name: 'Edge API',
                commonName: currentBundle.commonName,
                subjectAltNames: currentBundle.subjectAltNames,
                versionId: currentBundle.versionId,
                versionNumber: currentBundle.versionNumber,
                fingerprint: currentBundle.fingerprint,
                notBefore: currentBundle.notBefore,
                notAfter: currentBundle.notAfter,
              },
            ],
          }
          return Response.json(res)
        }

        // Remaining agent endpoints require HOST_TOKEN
        if (auth !== `Bearer ${HOST_TOKEN}`) {
          return Response.json(
            {
              error: { code: 'UNAUTHORIZED', message: 'Invalid host token' },
            },
            { status: 401 },
          )
        }

        if (req.method === 'GET' && url.pathname === '/api/v1/agent/config') {
          const res: AgentConfigResponse = {
            host: { id: 'host_edge_01', name: 'edge-01' },
            checkinIntervalSeconds: 300,
            certificates: [
              {
                certificateId: currentBundle.certificateId,
                name: 'Edge API',
                commonName: currentBundle.commonName,
                subjectAltNames: currentBundle.subjectAltNames,
                versionId: currentBundle.versionId,
                versionNumber: currentBundle.versionNumber,
                fingerprint: currentBundle.fingerprint,
                notBefore: currentBundle.notBefore,
                notAfter: currentBundle.notAfter,
              },
            ],
          }
          return Response.json(res)
        }

        const bundleMatch = url.pathname.match(/^\/api\/v1\/agent\/certificates\/([^/]+)\/bundle$/)
        if (req.method === 'GET' && bundleMatch) {
          const certId = decodeURIComponent(bundleMatch[1]!)
          const ifNoneMatch = req.headers.get('if-none-match')
          bundleRequests.push({ certId, ifNoneMatch })

          if (certId !== currentBundle.certificateId) {
            return Response.json(
              {
                error: { code: 'FORBIDDEN', message: 'Not granted' },
              },
              { status: 403 },
            )
          }

          const normalized = ifNoneMatch?.replace(/^"|"$/g, '')
          if (normalized && normalized === currentBundle.fingerprint) {
            return new Response(null, {
              status: 304,
              headers: { ETag: `"${currentBundle.fingerprint}"` },
            })
          }

          return Response.json(currentBundle, {
            status: 200,
            headers: { ETag: `"${currentBundle.fingerprint}"` },
          })
        }

        if (req.method === 'POST' && url.pathname === '/api/v1/agent/status') {
          const body = (await req.json()) as AgentStatusReport
          statusReports.push(body)
          return Response.json({ ok: true })
        }

        if (req.method === 'GET' && url.pathname === '/api/v1/agent/events') {
          sseRequests += 1
          let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller
              sseControllers.add(controller)
              controller.enqueue(textEncoder.encode(': connected\n\n'))
              if (splitNextSseFrame) {
                splitNextSseFrame = false
                const payload = `data: ${JSON.stringify({
                  type: 'sync',
                  certificateId: CERT_ID,
                  reason: 'chunked-test',
                  timestamp: 1234567890,
                })}\n\n`
                const splitAt = Math.floor(payload.length / 2)
                controller.enqueue(textEncoder.encode(payload.slice(0, splitAt)))
                setTimeout(() => {
                  try {
                    controller.enqueue(textEncoder.encode(payload.slice(splitAt)))
                    controller.close()
                  }
                  catch {
                    // ignore if closed
                  }
                  sseControllers.delete(controller)
                }, 15)
              }
            },
            cancel() {
              if (streamController) {
                sseControllers.delete(streamController)
              }
            },
          })

          req.signal.addEventListener('abort', () => {
            if (streamController) {
              sseControllers.delete(streamController)
              try {
                streamController.close()
              }
              catch {
                // ignore already closed
              }
            }
          }, { once: true })

          return new Response(stream, {
            status: 200,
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

    serverUrl = `http://127.0.0.1:${server.port}`
  })

  afterAll(async () => {
    for (const controller of sseControllers) {
      try {
        controller.close()
      }
      catch {
        // ignore
      }
    }
    sseControllers.clear()
    server.stop(true)
    await rm(tmpRoot, { recursive: true, force: true })
  })

  /** Appends a local rule; reload hooks only ever come from the host. */
  async function addLocalHook(configPath: string, command: string): Promise<void> {
    await appendFile(configPath, `\n[[certificates]]\nid = "${CERT_ID}"\nreload_hooks = ['${command}']\n`)
  }

  beforeEach(async () => {
    for (const controller of sseControllers) {
      try {
        controller.close()
      }
      catch {
        // ignore
      }
    }
    sseControllers.clear()
    sseRequests = 0
    splitNextSseFrame = false
    enrollSpent = false
    lastEnrollBody = null
    bundleRequests = []
    statusReports = []
    currentBundle = makePemBundle(1)
    await unlink(markerFile).catch(() => {})
  })

  test('enroll exchanges token, writes 0600 config, pulls atomically with modes, runs hook, and reports status', async () => {
    const workDir = await mkdtemp(path.join(tmpRoot, 'enroll-'))
    const configPath = path.join(workDir, 'nested', 'graft.toml')
    const certDir = path.join(workDir, 'certs')
    const dataDir = path.join(workDir, 'data')

    const res = await runCli([
      'enroll',
      '--server',
      serverUrl,
      '--token',
      ENROLL_TOKEN,
      '--config',
      configPath,
      '--cert-dir',
      certDir,
      '--data-dir',
      dataDir,
      '--no-pull',
    ])

    expect(res.exitCode).toBe(0)
    await addLocalHook(configPath, `touch "${markerFile}"`)
    expect((await runCli(['pull', '--config', configPath])).exitCode).toBe(0)
    expect(lastEnrollBody).not.toBeNull()
    expect(lastEnrollBody?.agentVersion).toBe(AGENT_VERSION)
    expect(lastEnrollBody?.platform).toBe(process.platform)

    // Config file saved with mode 0600 and persistent host token
    const configStat = await stat(configPath)
    expect(configStat.mode & 0o777).toBe(0o600)
    const configRaw = await readFile(configPath, 'utf8')
    expect(configRaw).toContain(HOST_TOKEN)
    expect(configRaw).not.toContain(ENROLL_TOKEN)

    // Deployed certificate files exist with exact permissions
    const targetDir = path.join(certDir, 'api.example.com')
    const privkeyPath = path.join(targetDir, 'privkey.pem')
    const certPath = path.join(targetDir, 'cert.pem')
    const chainPath = path.join(targetDir, 'chain.pem')
    const fullchainPath = path.join(targetDir, 'fullchain.pem')

    expect((await stat(privkeyPath)).mode & 0o777).toBe(0o600)
    expect((await stat(certPath)).mode & 0o777).toBe(0o644)
    expect((await stat(chainPath)).mode & 0o777).toBe(0o644)
    expect((await stat(fullchainPath)).mode & 0o777).toBe(0o644)

    expect(await readFile(privkeyPath, 'utf8')).toBe(currentBundle.files.privateKey)
    expect(await readFile(fullchainPath, 'utf8')).toBe(currentBundle.files.fullchain)

    // Reload hook ran and touched the marker file
    const markerExists = await stat(markerFile)
      .then(() => true)
      .catch(() => false)
    expect(markerExists).toBe(true)

    // POST /api/v1/agent/status was received
    expect(statusReports.length).toBe(1)
    const report = statusReports[0]!
    expect(report.certificates).toHaveLength(1)
    expect(report.certificates[0]?.certificateId).toBe(CERT_ID)
    expect(report.certificates[0]?.status).toBe('deployed')
    expect(report.certificates[0]?.fingerprint).toBe(currentBundle.fingerprint)
    expect(report.hooks).toHaveLength(1)
    expect(report.hooks[0]?.exitCode).toBe(0)

    // Second pull sends If-None-Match and receives 304 without re-running hook
    await unlink(markerFile)
    bundleRequests = []
    statusReports = []

    const secondPull = await runCli([
      'pull',
      '--config',
      configPath,
      '--json',
    ])
    expect(secondPull.exitCode).toBe(0)
    expect(bundleRequests).toHaveLength(1)
    expect(bundleRequests[0]?.ifNoneMatch).toBe(`"${currentBundle.fingerprint}"`)

    // Hook must NOT have run on 304 Not Modified
    const markerAfter304 = await stat(markerFile)
      .then(() => true)
      .catch(() => false)
    expect(markerAfter304).toBe(false)

    // Status report reflects not_modified with no hook executions
    expect(statusReports).toHaveLength(1)
    expect(statusReports[0]?.certificates[0]?.status).toBe('not_modified')
    expect(statusReports[0]?.hooks).toHaveLength(0)

    // Config show redacts the token
    const showRes = await runCli([
      'config',
      'show',
      '--config',
      configPath,
    ])
    expect(showRes.exitCode).toBe(0)
    expect(showRes.stdout).not.toContain(HOST_TOKEN)
    expect(showRes.stdout).toContain('gft_hst_****')

    // Status command reports in_sync
    const statusRes = await runCli([
      'status',
      '--config',
      configPath,
      '--json',
    ])
    expect(statusRes.exitCode).toBe(0)
    const statusJson = JSON.parse(statusRes.stdout) as {
      serverReachable: boolean
      certificates: Array<{ syncState: string }>
    }
    expect(statusJson.serverReachable).toBe(true)
    expect(statusJson.certificates[0]?.syncState).toBe('in_sync')

    // Doctor passes cleanly on 0600 config
    const doctorRes = await runCli(['doctor', '--config', configPath])
    expect(doctorRes.exitCode).toBe(0)
    expect(doctorRes.stdout).toContain('[PASS] Config syntax')
    expect(doctorRes.stdout).toContain('[PASS] Config permissions')
    expect(doctorRes.stdout).toContain('[PASS] Server health')
    expect(doctorRes.stdout).toContain('[PASS] Agent authentication')

    // Loose permissions trigger doctor warning
    await chmod(configPath, 0o644)
    const doctorWarnRes = await runCli(['doctor', '--config', configPath])
    expect(doctorWarnRes.exitCode).toBe(0)
    expect(doctorWarnRes.stdout).toContain('[WARN] Config permissions')
  })

  test('checksum mismatch rejects corrupted bundle without overwriting existing files', async () => {
    const workDir = await mkdtemp(path.join(tmpRoot, 'checksum-'))
    const configPath = path.join(workDir, 'graft.toml')
    const certDir = path.join(workDir, 'certs')
    const dataDir = path.join(workDir, 'data')

    // Initial enroll + valid deploy (v1)
    const initial = await runCli([
      'enroll',
      '--server',
      serverUrl,
      '--token',
      ENROLL_TOKEN,
      '--config',
      configPath,
      '--cert-dir',
      certDir,
      '--data-dir',
      dataDir,
    ])
    expect(initial.exitCode).toBe(0)
    await addLocalHook(configPath, `touch "${markerFile}"`)

    const targetDir = path.join(certDir, 'api.example.com')
    const originalCert = await readFile(path.join(targetDir, 'cert.pem'), 'utf8')
    const originalKey = await readFile(path.join(targetDir, 'privkey.pem'), 'utf8')

    // Server rotates to v2 with a corrupted checksum
    statusReports = []
    currentBundle = makePemBundle(2, true)

    const corruptedPull = await runCli(['pull', '--config', configPath])
    expect(corruptedPull.exitCode).not.toBe(0)

    // Existing v1 files on disk MUST remain untouched
    expect(await readFile(path.join(targetDir, 'cert.pem'), 'utf8')).toBe(originalCert)
    expect(await readFile(path.join(targetDir, 'privkey.pem'), 'utf8')).toBe(originalKey)

    // Hook MUST NOT have run
    const markerExists = await stat(markerFile)
      .then(() => true)
      .catch(() => false)
    expect(markerExists).toBe(false)

    // Failure was reported to POST /api/v1/agent/status
    expect(statusReports).toHaveLength(1)
    expect(statusReports[0]?.certificates[0]?.status).toBe('deploy_error')
    expect(statusReports[0]?.certificates[0]?.error).toContain('Checksum verification failed')
  })

  test('failing reload hook reports non-zero exitCode and stderr back to server', async () => {
    const workDir = await mkdtemp(path.join(tmpRoot, 'hook-fail-'))
    const configPath = path.join(workDir, 'graft.toml')
    const certDir = path.join(workDir, 'certs')
    const dataDir = path.join(workDir, 'data')

    const reg = await runCli([
      'register',
      '--server',
      serverUrl,
      '--token',
      HOST_TOKEN,
      '--config',
      configPath,
      '--cert-dir',
      certDir,
      '--data-dir',
      dataDir,
    ])
    expect(reg.exitCode).toBe(0)
    expect(reg.stdout).toContain('api.example.com')
    await addLocalHook(configPath, 'echo "nginx syntax error" >&2; exit 2')

    const pullRes = await runCli(['pull', '--config', configPath])
    expect(pullRes.exitCode).not.toBe(0)

    expect(statusReports).toHaveLength(1)
    const report = statusReports[0]!
    expect(report.hooks).toHaveLength(1)
    expect(report.hooks[0]?.exitCode).toBe(2)
    expect(report.hooks[0]?.stderr).toContain('nginx syntax error')
    expect(report.certificates[0]?.certificateId).toBe(CERT_ID)
    expect(report.certificates[0]?.status).toBe('pulled')
  })

  test('install systemd, cron, and launchd generate clean scheduler configurations', async () => {
    const systemdRes = await runCli([
      'install',
      'systemd',
      '--interval',
      '5m',
      '--binary',
      '/usr/local/bin/graft',
      '--config',
      '/etc/graft/graft.toml',
    ])
    expect(systemdRes.exitCode).toBe(0)
    expect(systemdRes.stdout).toContain('[Service]')
    expect(systemdRes.stdout).toContain('ExecStart=/usr/local/bin/graft pull --config /etc/graft/graft.toml')
    expect(systemdRes.stdout).toContain('[Timer]')
    expect(systemdRes.stdout).toContain('OnUnitActiveSec=5m')

    // Also test --write with custom --output-dir
    const unitOutDir = await mkdtemp(path.join(tmpRoot, 'systemd-units-'))
    const writeRes = await runCli([
      'install',
      'systemd',
      '--interval',
      '10m',
      '--write',
      '--output-dir',
      unitOutDir,
    ])
    expect(writeRes.exitCode).toBe(0)
    const writtenTimer = await readFile(path.join(unitOutDir, 'graft.timer'), 'utf8')
    expect(writtenTimer).toContain('OnUnitActiveSec=10m')

    const cronRes = await runCli([
      'install',
      'cron',
      '--interval',
      '5m',
      '--binary',
      '/usr/local/bin/graft',
      '--config',
      '/etc/graft/graft.toml',
    ])
    expect(cronRes.exitCode).toBe(0)
    expect(cronRes.stdout).toContain('*/5 * * * * /usr/local/bin/graft pull --config /etc/graft/graft.toml')

    const launchdRes = await runCli([
      'install',
      'launchd',
      '--interval',
      '300',
      '--binary',
      '/usr/local/bin/graft',
      '--config',
      '/etc/graft/graft.toml',
    ])
    expect(launchdRes.exitCode).toBe(0)
    expect(launchdRes.stdout).toContain('<key>StartInterval</key>')
    expect(launchdRes.stdout).toContain('<integer>300</integer>')
    expect(launchdRes.stdout).toContain('<string>/usr/local/bin/graft</string>')
  })

  test('supports token_file, local certificate rules, --dry-run, config init, and enroll --no-pull', async () => {
    const workDir = await mkdtemp(path.join(tmpRoot, 'overrides-'))
    const initConfigPath = path.join(workDir, 'init.toml')
    const initRes = await runCli([
      'config',
      'init',
      '--config',
      initConfigPath,
    ])
    expect(initRes.exitCode).toBe(0)
    expect((await stat(initConfigPath)).mode & 0o777).toBe(0o600)

    // enroll --no-pull does not fetch bundle or report status
    const noPullConfig = path.join(workDir, 'nopull.toml')
    const noPullRes = await runCli([
      'enroll',
      '--server',
      serverUrl,
      '--token',
      ENROLL_TOKEN,
      '--config',
      noPullConfig,
      '--no-pull',
    ])
    expect(noPullRes.exitCode).toBe(0)
    expect(bundleRequests).toHaveLength(0)
    expect(statusReports).toHaveLength(0)

    // Config using token_file + per-cert install_path & local reload_hooks
    const tokenFile = path.join(workDir, 'host.token')
    await Bun.write(tokenFile, `${HOST_TOKEN}\n`)
    const customCertDir = path.join(workDir, 'custom-nginx-ssl')
    const localHookMarker = path.join(workDir, 'local-hook.marker')
    const dataDir = path.join(workDir, 'data')
    const customConfigPath = path.join(workDir, 'custom.toml')

    await Bun.write(
      customConfigPath,
      [
        `server_url = "${serverUrl}"`,
        `token_file = "${tokenFile}"`,
        `data_dir = "${dataDir}"`,
        `poll_interval = "5m"`,
        `reload_timeout = "30s"`,
        '',
        '[defaults]',
        `cert_dir = "${path.join(workDir, 'unused-certs')}"`,
        'private_key_mode = "0600"',
        'cert_mode = "0644"',
        '',
        '[[certificates]]',
        `id = "${CERT_ID}"`,
        `install_path = "${customCertDir}"`,
        `reload_hooks = ['touch "${localHookMarker}"']`,
        '',
      ].join('\n'),
    )

    // Dry run does not write files, run hooks, or report status
    const dryRes = await runCli([
      'pull',
      '--config',
      customConfigPath,
      '--dry-run',
    ])
    expect(dryRes.exitCode).toBe(0)
    expect(dryRes.stdout).toContain('[dry-run]')
    expect(statusReports).toHaveLength(0)
    expect(
      await stat(path.join(customCertDir, 'privkey.pem'))
        .then(() => true)
        .catch(() => false),
    ).toBe(false)

    // Real pull writes to the local install_path and runs only the local hook
    const pullRes = await runCli(['pull', '--config', customConfigPath])
    expect(pullRes.exitCode).toBe(0)
    expect(await readFile(path.join(customCertDir, 'cert.pem'), 'utf8')).toBe(
      currentBundle.files.certificate,
    )
    expect(
      await stat(localHookMarker)
        .then(() => true)
        .catch(() => false),
    ).toBe(true)
    expect(statusReports).toHaveLength(1)
    expect(statusReports[0]?.hooks).toHaveLength(1)
  })

  test('subscribeAgentEvents parses SSE frames across chunk boundaries', async () => {
    splitNextSseFrame = true
    const client = new AgentClient(serverUrl, HOST_TOKEN)
    const ac = new AbortController()
    const events: Array<{ type: string, certificateId?: string, reason?: string, timestamp: number }> = []

    await client.subscribeAgentEvents(ac.signal, (event) => {
      events.push(event)
    })

    expect(sseRequests).toBe(1)
    expect(events).toEqual([
      {
        type: 'sync',
        certificateId: CERT_ID,
        reason: 'chunked-test',
        timestamp: 1234567890,
      },
    ])
  })

  test('daemon pulls rotated certificate immediately on SSE sync event without waiting for poll_interval', async () => {
    const workDir = await mkdtemp(path.join(tmpRoot, 'daemon-sse-'))
    const configPath = path.join(workDir, 'graft.toml')
    const certDir = path.join(workDir, 'certs')
    const dataDir = path.join(workDir, 'data')

    const reg = await runCli([
      'register',
      '--server',
      serverUrl,
      '--token',
      HOST_TOKEN,
      '--config',
      configPath,
      '--cert-dir',
      certDir,
      '--data-dir',
      dataDir,
    ])
    expect(reg.exitCode).toBe(0)
    await addLocalHook(configPath, `touch "${markerFile}"`)

    const waitUntil = async (predicate: () => boolean | Promise<boolean>, timeoutMs = 5000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (await predicate()) {
          return
        }
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
    }

    const proc = Bun.spawn(
      [
        process.execPath,
        CLI_ENTRY,
        'daemon',
        '--config',
        configPath,
        '--interval',
        '1h',
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )

    try {
      const certPath = path.join(certDir, 'api.example.com', 'cert.pem')
      await waitUntil(() => statusReports.length >= 1 && sseControllers.size >= 1)
      expect(await readFile(certPath, 'utf8')).toBe(currentBundle.files.certificate)

      // Rotate to v2 on the server, reset status reports and marker, then push SSE sync
      const v2Bundle = makePemBundle(2)
      currentBundle = v2Bundle
      statusReports = []
      await unlink(markerFile).catch(() => {})

      emitSseEvent({
        type: 'sync',
        certificateId: CERT_ID,
        reason: 'certificate_rotated',
        timestamp: Date.now(),
      })

      await waitUntil(async () => {
        if (statusReports.length < 1) {
          return false
        }
        const diskCert = await readFile(certPath, 'utf8').catch(() => '')
        return diskCert === v2Bundle.files.certificate
      })

      expect(statusReports[0]?.certificates[0]?.fingerprint).toBe(v2Bundle.fingerprint)
      expect(statusReports[0]?.certificates[0]?.status).toBe('deployed')
      expect(
        await stat(markerFile)
          .then(() => true)
          .catch(() => false),
      ).toBe(true)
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
    expect(stdout).toContain('push: enabled')
    expect(stderr).toBe('')
  })

  test('daemon --no-push skips SSE subscription and exits cleanly on SIGTERM', async () => {
    const workDir = await mkdtemp(path.join(tmpRoot, 'daemon-nopush-'))
    const configPath = path.join(workDir, 'graft.toml')
    const certDir = path.join(workDir, 'certs')
    const dataDir = path.join(workDir, 'data')

    const reg = await runCli([
      'register',
      '--server',
      serverUrl,
      '--token',
      HOST_TOKEN,
      '--config',
      configPath,
      '--cert-dir',
      certDir,
      '--data-dir',
      dataDir,
    ])
    expect(reg.exitCode).toBe(0)

    const proc = Bun.spawn(
      [
        process.execPath,
        CLI_ENTRY,
        'daemon',
        '--config',
        configPath,
        '--interval',
        '1h',
        '--no-push',
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )

    try {
      const deadline = Date.now() + 5000
      while (statusReports.length < 1 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      expect(statusReports.length).toBe(1)
      expect(sseRequests).toBe(0)
    }
    finally {
      proc.kill('SIGTERM')
    }

    const [exitCode, stdout] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
    ])
    expect(exitCode).toBe(0)
    expect(stdout).toContain('push: disabled')
    expect(sseRequests).toBe(0)
  })
})
