import type { Hono } from 'hono'
import type { GraftServer } from '../src/app'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createServer } from '../src/app'

// 64 hex chars = 32 bytes, a fixed master key for deterministic tests.
const MASTER_KEY = 'ab'.repeat(32)

interface Client {
  server: GraftServer
  app: Hono
  cookie: string | null
}

async function newClient(): Promise<Client> {
  const server = await createServer({
    dbPath: ':memory:',
    masterKey: MASTER_KEY,
    dataDir: join(tmpdir(), 'graft-test'),
    startScheduler: false,
    webDir: null,
  })
  return { server, app: server.app, cookie: null }
}

async function request(
  app: Hono,
  path: string,
  init: {
    method?: string
    body?: unknown
    cookie?: string | null
    headers?: Record<string, string>
  } = {},
): Promise<Response> {
  const headers = new Headers(init.headers ?? {})
  if (init.cookie)
    headers.set('cookie', `graft_sid=${init.cookie}`)
  let payload: string | undefined
  if (init.body !== undefined) {
    headers.set('content-type', 'application/json')
    payload = JSON.stringify(init.body)
  }
  return app.request(path, { method: init.method ?? 'GET', headers, body: payload })
}

function sessionCookie(res: Response): string | null {
  const sc = res.headers.get('set-cookie')
  if (!sc)
    return null
  const m = /graft_sid=([^;]+)/.exec(sc)
  return m ? m[1]! : null
}

async function json(res: Response): Promise<any> {
  return res.json()
}

/** Read SSE chunks until the accumulated text satisfies `predicate`. */
async function readSse(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean,
  timeoutMs = 5000,
): Promise<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), null)
    })
    const result = await Promise.race([
      reader.read(),
      timeout,
    ])
    if (timer)
      clearTimeout(timer)
    if (result === null || result.done)
      break
    buffer += decoder.decode(result.value, { stream: true })
    if (predicate(buffer))
      return buffer
  }
  throw new Error(`Timed out waiting for SSE event. Received: ${buffer}`)
}

/** Create a server, run setup, and return an authenticated client + the local CA. */
async function setupClient(): Promise<{ client: Client, issuer: any }> {
  const client = await newClient()

  const statusRes = await request(client.app, '/api/v1/auth/status')
  expect(statusRes.status).toBe(200)
  expect((await json(statusRes)).needsSetup).toBe(true)

  const setupRes = await request(client.app, '/api/v1/auth/setup', {
    method: 'POST',
    body: {
      username: 'admin',
      email: 'admin@example.com',
      password: 'supersecret1',
      publicUrl: 'http://localhost:4000',
      createLocalCa: true,
    },
  })
  expect(setupRes.status).toBe(201)
  const setupBody = await json(setupRes)
  expect(setupBody.user.username).toBe('admin')
  expect(setupBody.issuer).toBeTruthy()
  expect(setupBody.issuer.kind).toBe('local_ca')

  client.cookie = sessionCookie(setupRes)
  expect(client.cookie).toBeTruthy()

  const statusAfter = await request(client.app, '/api/v1/auth/status', { cookie: client.cookie })
  const statusBody = await json(statusAfter)
  expect(statusBody.authenticated).toBe(true)
  expect(statusBody.user.username).toBe('admin')

  return { client, issuer: setupBody.issuer }
}

async function issueWildcard(
  client: Client,
  issuerId: string,
): Promise<{ certificate: any, certId: string }> {
  const res = await request(client.app, '/api/v1/admin/certificates', {
    method: 'POST',
    cookie: client.cookie,
    body: {
      subjectAltNames: ['*.example.com', 'example.com'],
      issuerId,
      challengeType: 'local',
      keyType: 'ec-p256',
      validityDays: 90,
    },
  })
  expect(res.status).toBe(201)
  const body = await json(res)
  const certificate = body.certificate
  expect(certificate.commonName).toBe('*.example.com')
  expect(certificate.subjectAltNames).toEqual(['*.example.com', 'example.com'])
  expect(certificate.activeVersion).toBeTruthy()
  expect(certificate.activeVersionDetail).toBeTruthy()
  expect(certificate.activeVersionDetail.fingerprintSha256).toMatch(/^sha256:/)
  return { certificate, certId: certificate.id }
}

describe('Graft server auth', () => {
  let client: Client

  beforeAll(async () => {
    client = await newClient()
  })

  afterAll(() => client.server.stop())

  test('reports needsSetup before any user exists', async () => {
    const res = await request(client.app, '/api/v1/auth/status')
    const body = await json(res)
    expect(body.needsSetup).toBe(true)
    expect(body.authenticated).toBe(false)
    expect(body.user).toBeNull()
  })

  test('login fails before setup', async () => {
    const res = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'nope' },
    })
    expect(res.status).toBe(401)
  })

  test('setup creates admin, local CA, and a session', async () => {
    const res = await request(client.app, '/api/v1/auth/setup', {
      method: 'POST',
      body: {
        username: 'admin',
        email: 'admin@example.com',
        password: 'supersecret1',
        publicUrl: 'http://localhost:4000',
        createLocalCa: true,
      },
    })
    expect(res.status).toBe(201)
    expect(res.headers.get('set-cookie')).not.toMatch(/;\s*secure\b/i)
    const body = await json(res)
    expect(body.user.username).toBe('admin')
    expect(body.issuer.kind).toBe('local_ca')
    client.cookie = sessionCookie(res)
    expect(client.cookie).toBeTruthy()
  })

  test('rejects a second setup attempt', async () => {
    const res = await request(client.app, '/api/v1/auth/setup', {
      method: 'POST',
      body: {
        username: 'other',
        email: 'other@example.com',
        password: 'supersecret1',
        publicUrl: 'http://localhost:4000',
        createLocalCa: false,
      },
    })
    expect(res.status).toBe(409)
    const body = await json(res)
    expect(body.error.code).toBe('SETUP_COMPLETE')
  })

  test('login by username and by email both work', async () => {
    const byName = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    expect(byName.status).toBe(200)
    expect((await json(byName)).user.email).toBe('admin@example.com')

    const byEmail = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin@example.com', password: 'supersecret1' },
    })
    expect(byEmail.status).toBe(200)
  })

  test('session cookies are Secure behind HTTPS forwarding', async () => {
    const headers = { 'x-forwarded-proto': ' HTTPS , http' }
    const res = await request(client.app, 'http://localhost:4000/api/v1/auth/login', {
      method: 'POST',
      headers,
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toMatch(/;\s*secure\b/i)

    const logout = await request(client.app, 'http://localhost:4000/api/v1/auth/logout', {
      method: 'POST',
      headers,
      cookie: sessionCookie(res),
    })
    expect(logout.headers.get('set-cookie')).toMatch(/;\s*secure\b/i)
  })

  test('logout clears the session', async () => {
    const res = await request(client.app, '/api/v1/auth/logout', { method: 'POST', cookie: client.cookie })
    expect(res.status).toBe(200)
    const after = await request(client.app, '/api/v1/admin/overview', { cookie: client.cookie })
    expect(after.status).toBe(401)
  })
})

describe('Graft certificate lifecycle', () => {
  let client: Client
  let issuer: any

  beforeAll(async () => {
    const s = await setupClient()
    client = s.client
    issuer = s.issuer
  })

  afterAll(() => client.server.stop())

  test('creates a wildcard *.example.com certificate via Local CA', async () => {
    const res = await request(client.app, '/api/v1/admin/certificates', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        subjectAltNames: ['*.example.com', 'example.com'],
        issuerId: issuer.id,
        challengeType: 'local',
        keyType: 'ec-p256',
        validityDays: 90,
      },
    })
    expect(res.status).toBe(201)
    const { certificate } = await json(res)
    expect(certificate.commonName).toBe('*.example.com')
    expect(certificate.activeVersionDetail.fingerprintSha256).toMatch(/^sha256:/)
    expect(certificate.activeVersionDetail.chain.length).toBeGreaterThan(0)
    expect(certificate.validity).toBe('valid')
  })

  test('blocks deleting an in-use issuer with 409 IN_USE', async () => {
    const res = await request(client.app, `/api/v1/admin/issuers/${issuer.id}`, {
      method: 'DELETE',
      cookie: client.cookie,
    })
    expect(res.status).toBe(409)
    const body = await json(res)
    expect(body.error.code).toBe('IN_USE')
    expect(Array.isArray(body.error.details.dependents)).toBe(true)
    expect(body.error.details.dependents.length).toBeGreaterThan(0)
    expect(body.error.details.dependents[0]).toMatchObject({
      commonName: '*.example.com',
    })
    expect(body.error.details.dependentCount).toBe(body.error.details.dependents.length)
  })

  test('exposes issuer root.pem and fullchain.pem without private keys', async () => {
    const rootRes = await request(client.app, `/api/v1/admin/issuers/${issuer.id}/root.pem`, {
      cookie: client.cookie,
    })
    expect(rootRes.status).toBe(200)
    expect(await rootRes.text()).toContain('BEGIN CERTIFICATE')

    const certsRes = await request(client.app, '/api/v1/admin/certificates', { cookie: client.cookie })
    const { certificates } = await json(certsRes)
    expect(certificates.length).toBeGreaterThan(0)
    const certId = certificates[0].id

    const fcRes = await request(client.app, `/api/v1/admin/certificates/${certId}/fullchain.pem`, {
      cookie: client.cookie,
    })
    expect(fcRes.status).toBe(200)
    expect(await fcRes.text()).not.toContain('PRIVATE KEY')
  })
})

describe('Graft agent enrollment & pull protocol', () => {
  let client: Client
  let issuer: any
  let certId: string
  let host: any
  let enrollment: any
  let hostToken: string

  beforeAll(async () => {
    const s = await setupClient()
    client = s.client
    issuer = s.issuer
    const issued = await issueWildcard(client, issuer.id)
    certId = issued.certId
  })

  afterAll(() => client.server.stop())

  test('creates a host with an enrollment token', async () => {
    const res = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'web-01',
        labels: ['prod'],
        grants: [
          { certificateId: certId },
        ],
      },
    })
    expect(res.status).toBe(201)
    const body = await json(res)
    host = body.host
    enrollment = body.enrollmentToken
    expect(host.name).toBe('web-01')
    expect(host.syncState).toBe('never_seen')
    expect(enrollment.plaintext).toMatch(/^gft_enr_/)
    expect(enrollment.record.type).toBe('enrollment')
    // plaintext is never stored in the returned record
    expect(enrollment.record).not.toHaveProperty('token')
  })

  test('exchanges the single-use enrollment token for a host token', async () => {
    const res = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: { authorization: `Bearer ${enrollment.plaintext}` },
      body: { platform: 'linux', arch: 'x64', agentVersion: '0.1.0' },
    })
    expect(res.status).toBe(201)
    const body = await json(res)
    expect(body.host.id).toBe(host.id)
    expect(body.hostToken).toMatch(/^gft_hst_/)
    expect(body.checkinIntervalSeconds).toBeGreaterThan(0)
    expect(body.certificates.length).toBe(1)
    expect(body.certificates[0].commonName).toBe('*.example.com')
    hostToken = body.hostToken
  })

  test('rejects replay of a spent enrollment token', async () => {
    const res = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: { authorization: `Bearer ${enrollment.plaintext}` },
      body: { platform: 'linux', arch: 'x64' },
    })
    expect(res.status).toBe(401)
  })

  test('serves a bundle and returns 304 Not Modified on the second pull', async () => {
    const res = await request(client.app, `/api/v1/agent/certificates/${certId}/bundle`, {
      headers: { authorization: `Bearer ${hostToken}` },
    })
    expect(res.status).toBe(200)
    const etag = res.headers.get('etag')
    expect(etag).toBeTruthy()

    const bundle = await json(res)
    expect(bundle.files.certificate).toContain('BEGIN CERTIFICATE')
    expect(bundle.files.privateKey).toContain('PRIVATE KEY')
    expect(bundle.checksums).toHaveProperty('privateKey')
    expect(bundle.fingerprint).toMatch(/^sha256:/)

    const second = await request(client.app, `/api/v1/agent/certificates/${certId}/bundle`, {
      headers: { 'authorization': `Bearer ${hostToken}`, 'if-none-match': etag! },
    })
    expect(second.status).toBe(304)
    expect(second.headers.get('etag')).toBe(etag)
  })

  test('denies bundle access to a host without a grant', async () => {
    // Create a second host with no grants, enroll it, and confirm 403.
    const hostRes = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: { name: 'web-02' },
    })
    const { enrollmentToken } = await json(hostRes)
    const enrollRes = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: { authorization: `Bearer ${enrollmentToken.plaintext}` },
      body: {},
    })
    const otherToken = (await json(enrollRes)).hostToken
    const res = await request(client.app, `/api/v1/agent/certificates/${certId}/bundle`, {
      headers: { authorization: `Bearer ${otherToken}` },
    })
    expect(res.status).toBe(403)
  })

  test('reports status and transitions sync state never_seen -> in_sync -> apply_failed', async () => {
    const bundleRes = await request(client.app, `/api/v1/agent/certificates/${certId}/bundle`, {
      headers: { authorization: `Bearer ${hostToken}` },
    })
    const bundle = await json(bundleRes)
    const fingerprint = bundle.fingerprint

    const deployRes = await request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: { authorization: `Bearer ${hostToken}` },
      body: {
        agentVersion: '0.1.0',
        platform: 'linux',
        arch: 'x64',
        certificates: [
          { certificateId: certId, fingerprint, status: 'deployed' },
        ],
      },
    })
    expect(deployRes.status).toBe(200)

    const hostsRes = await request(client.app, '/api/v1/admin/hosts', { cookie: client.cookie })
    const { hosts } = await json(hostsRes)
    const updated = hosts.find((h: any) => h.id === host.id)
    expect(updated.syncState).toBe('in_sync')

    const failRes = await request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: { authorization: `Bearer ${hostToken}` },
      body: {
        certificates: [
          { certificateId: certId, status: 'deploy_error', error: 'reload failed' },
        ],
      },
    })
    expect(failRes.status).toBe(200)

    const hostsRes2 = await request(client.app, '/api/v1/admin/hosts', { cookie: client.cookie })
    const { hosts: hosts2 } = await json(hostsRes2)
    const updated2 = hosts2.find((h: any) => h.id === host.id)
    expect(updated2.syncState).toBe('apply_failed')
  })

  test('revoking a host token locks the agent out', async () => {
    const tokensRes = await request(client.app, `/api/v1/admin/tokens?hostId=${host.id}`, {
      cookie: client.cookie,
    })
    const { tokens } = await json(tokensRes)
    const hostTokenRecord = tokens.find((t: any) => t.type === 'host')
    expect(hostTokenRecord).toBeTruthy()

    const revokeRes = await request(client.app, `/api/v1/admin/tokens/${hostTokenRecord.id}/revoke`, {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(revokeRes.status).toBe(200)
    expect((await json(revokeRes)).record.revokedAt).not.toBeNull()

    const res = await request(client.app, `/api/v1/agent/config`, {
      headers: { authorization: `Bearer ${hostToken}` },
    })
    expect(res.status).toBe(401)
  })
})

describe('Graft agent SSE events', () => {
  let client: Client
  let issuer: any
  let certId: string
  let hostId: string
  let hostToken: string

  beforeAll(async () => {
    const s = await setupClient()
    client = s.client
    issuer = s.issuer
    const issued = await issueWildcard(client, issuer.id)
    certId = issued.certId

    const hostRes = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'sse-01',
        grants: [
          { certificateId: certId },
        ],
      },
    })
    expect(hostRes.status).toBe(201)
    const { host, enrollmentToken } = await json(hostRes)
    hostId = host.id

    const enrollRes = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: { authorization: `Bearer ${enrollmentToken.plaintext}` },
      body: { platform: 'linux', arch: 'x64', agentVersion: '0.1.0' },
    })
    expect(enrollRes.status).toBe(201)
    hostToken = (await json(enrollRes)).hostToken
  })

  afterAll(() => client.server.stop())

  test('agent events endpoint requires a host token', async () => {
    const res = await request(client.app, '/api/v1/agent/events')
    expect(res.status).toBe(401)
  })

  test('streams connected, then sync when a granted certificate is renewed', async () => {
    const res = await request(client.app, '/api/v1/agent/events', {
      headers: { authorization: `Bearer ${hostToken}` },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(res.headers.get('cache-control')).toContain('no-cache')

    const reader = res.body!.getReader()
    const connected = await readSse(reader, text => text.includes('"type":"connected"'))
    expect(connected).toContain('"type":"connected"')
    expect(connected).toContain(hostId)

    const renewRes = await request(client.app, `/api/v1/admin/certificates/${certId}/renew`, {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(renewRes.status).toBe(200)

    const sync = await readSse(reader, text => text.includes('"type":"sync"'))
    expect(sync).toContain(`"certificateId":"${certId}"`)
    expect(sync).toContain('"reason":"renewed"')

    await reader.cancel()
  })
})

describe('Graft admin API tokens & audit', () => {
  let client: Client

  beforeAll(async () => {
    const s = await setupClient()
    client = s.client
  })

  afterAll(() => client.server.stop())

  test('issues an admin API token (plaintext returned once, hashed at rest)', async () => {
    const res = await request(client.app, '/api/v1/admin/tokens', {
      method: 'POST',
      cookie: client.cookie,
      body: { type: 'api', label: 'ci' },
    })
    expect(res.status).toBe(201)
    const body = await json(res)
    expect(body.plaintext).toMatch(/^gft_api_/)
    expect(body.record.type).toBe('api')
    // Only the SHA-256 hash is stored; the raw token is not in the record.
    expect(JSON.stringify(body.record)).not.toContain(body.plaintext)

    // The API token works as a Bearer credential on admin routes.
    const overview = await request(client.app, '/api/v1/admin/overview', {
      headers: { authorization: `Bearer ${body.plaintext}` },
    })
    expect(overview.status).toBe(200)
  })

  test('audit log records mutations and supports cursor pagination', async () => {
    const res = await request(client.app, '/api/v1/admin/audit', { cookie: client.cookie })
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.items.length).toBeGreaterThan(0)
    expect(body.items[0]).toHaveProperty('event')
    expect(body.items[0]).toHaveProperty('createdAt')

    // Export produces JSONL.
    const exportRes = await request(client.app, '/api/v1/admin/audit/export', { cookie: client.cookie })
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('content-type')).toContain('x-ndjson')
    const lines = (await exportRes.text()).trim().split('\n').filter(Boolean)
    expect(lines.length).toBeGreaterThan(0)
    expect(() => JSON.parse(lines[0]!)).not.toThrow()
  })

  test('never leaks private keys through the Admin API', async () => {
    // Issue a cert, then inspect every admin response body for private keys.
    const issuersRes = await request(client.app, '/api/v1/admin/issuers', { cookie: client.cookie })
    const { issuers } = await json(issuersRes)
    expect(issuers.length).toBeGreaterThan(0)

    const certRes = await request(client.app, '/api/v1/admin/certificates', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        subjectAltNames: ['api.example.com'],
        issuerId: issuers[0].id,
        challengeType: 'local',
      },
    })
    expect(certRes.status).toBe(201)
    const { certificate } = await json(certRes)

    const detailRes = await request(client.app, `/api/v1/admin/certificates/${certificate.id}`, {
      cookie: client.cookie,
    })
    const detailText = await detailRes.text()
    expect(detailText).not.toContain('PRIVATE KEY')

    const listRes = await request(client.app, '/api/v1/admin/certificates', { cookie: client.cookie })
    expect(await listRes.text()).not.toContain('PRIVATE KEY')

    const issuerListText = await (await request(client.app, '/api/v1/admin/issuers', { cookie: client.cookie })).text()
    expect(issuerListText).not.toContain('PRIVATE KEY')

    const dnsListText = await (await request(client.app, '/api/v1/admin/dns-providers', { cookie: client.cookie })).text()
    expect(dnsListText).not.toContain('PRIVATE KEY')
  })

  test('overview and settings are reachable and consistent', async () => {
    const overviewRes = await request(client.app, '/api/v1/admin/overview', { cookie: client.cookie })
    expect(overviewRes.status).toBe(200)
    const overview = await json(overviewRes)
    expect(overview.counts.certificatesTotal).toBeGreaterThan(0)
    expect(overview.onboarding.hasIssuer).toBe(true)

    const settingsRes = await request(client.app, '/api/v1/admin/settings', { cookie: client.cookie })
    expect(settingsRes.status).toBe(200)
    const { settings, system } = await json(settingsRes)
    expect(system.masterKeySource).toBe('env')
    expect(settings.publicUrl).toBe('http://localhost:4000')

    const patchRes = await request(client.app, '/api/v1/admin/settings', {
      method: 'PATCH',
      cookie: client.cookie,
      body: { defaultLocale: 'zh' },
    })
    expect(patchRes.status).toBe(200)
    expect((await json(patchRes)).settings.defaultLocale).toBe('zh')
  })

  test('changing a password updates login and revokes other sessions', async () => {
    const otherLogin = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    expect(otherLogin.status).toBe(200)
    const otherCookie = sessionCookie(otherLogin)
    expect(otherCookie).toBeTruthy()

    const res = await request(client.app, '/api/v1/admin/settings/password', {
      method: 'POST',
      cookie: client.cookie,
      body: { currentPassword: 'supersecret1', newPassword: 'newsecret1' },
    })
    expect(res.status).toBe(200)
    expect((await request(client.app, '/api/v1/admin/settings', { cookie: client.cookie })).status).toBe(200)
    expect((await request(client.app, '/api/v1/admin/settings', { cookie: otherCookie })).status).toBe(401)

    // Old password no longer works.
    const oldLogin = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    expect(oldLogin.status).toBe(401)

    const newLogin = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'newsecret1' },
    })
    expect(newLogin.status).toBe(200)
  })
})

describe('Graft SSE, renewal & public endpoints', () => {
  let client: Client
  let issuer: any
  let certId: string

  beforeAll(async () => {
    const s = await setupClient()
    client = s.client
    issuer = s.issuer
    const issued = await issueWildcard(client, issuer.id)
    certId = issued.certId
  })

  afterAll(() => client.server.stop())

  test('admin events endpoint requires auth', async () => {
    const res = await request(client.app, '/api/v1/admin/events')
    expect(res.status).toBe(401)
  })

  test('admin events stream emits the connected event', async () => {
    const res = await request(client.app, '/api/v1/admin/events', { cookie: client.cookie })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const reader = res.body!.getReader()
    const { value } = await reader.read()
    const text = new TextDecoder().decode(value)
    expect(text).toContain('"type":"connected"')
    await reader.cancel()
  })

  test('force renew creates a new active version', async () => {
    const before = await request(client.app, `/api/v1/admin/certificates/${certId}`, { cookie: client.cookie })
    const beforeBody = await json(before)
    expect(beforeBody.certificate.activeVersion.versionNumber).toBe(1)

    const res = await request(client.app, `/api/v1/admin/certificates/${certId}/renew`, {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.certificate.activeVersion.versionNumber).toBe(2)
    expect(body.certificate.versions.length).toBe(2)
    expect(body.certificate.versions[0].status).toBe('active')
    expect(body.certificate.versions[1].status).toBe('superseded')
  })

  test('manual renewal sweep reports no due certificates', async () => {
    const res = await request(client.app, '/api/v1/admin/renewal/run', {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body).toHaveProperty('checked')
    expect(body).toHaveProperty('renewed')
    expect(body).toHaveProperty('failed')
  })

  test('health and install.sh are public', async () => {
    const health = await request(client.app, '/health')
    expect(health.status).toBe(200)
    expect((await json(health)).ok).toBe(true)

    const install = await request(client.app, '/install.sh')
    expect(install.status).toBe(200)
    expect(install.headers.get('content-type')).toContain('shellscript')
    expect(await install.text()).toContain('GRAFT_ENROLL_TOKEN')
  })

  test('install.sh verifies downloads, detects the platform, and is valid POSIX sh', async () => {
    const script = await (await request(client.app, '/install.sh')).text()
    expect(script).toContain('SHA256SUMS')
    expect(script).toContain('sha256sum')
    expect(script).toContain('shasum -a 256')
    expect(script).toContain('aarch64 | arm64) arch=arm64')
    expect(script).toContain('/lib/ld-musl-*')
    expect(script).toContain('export GRAFT_ENROLL_TOKEN="$token"\n  "$GRAFT_BIN" enroll --server "$server"\n')
    expect(script).not.toContain('--token')

    const check = Bun.spawnSync(['sh', '-n'], {
      stdin: Buffer.from(script),
    })
    expect(check.stderr.toString()).toBe('')
    expect(check.exitCode).toBe(0)
  })

  test('install.ps1 is public and verifies the Windows binary', async () => {
    const res = await request(client.app, '/install.ps1')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    const script = await res.text()
    expect(script).toContain('$env:GRAFT_ENROLL_TOKEN = $token\n  & $graft enroll --server $server\n')
    expect(script).not.toContain('--token')
    expect(script).toContain('graft-windows-x64.exe')
    expect(script).toContain('SHA256SUMS')
    expect(script).toContain('Get-FileHash -Algorithm SHA256')
  })

  test('unknown acme challenge token returns 404', async () => {
    const res = await request(client.app, '/.well-known/acme-challenge/does-not-exist')
    expect(res.status).toBe(404)
  })
})

describe('Graft agent SSE push channel', () => {
  let client: Client
  let issuer: any
  let certId: string
  let host: any
  let hostToken: string

  beforeAll(async () => {
    const s = await setupClient()
    client = s.client
    issuer = s.issuer
    const issued = await issueWildcard(client, issuer.id)
    certId = issued.certId

    const hostRes = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'sse-01',
        grants: [
          { certificateId: certId },
        ],
      },
    })
    expect(hostRes.status).toBe(201)
    const hostBody = await json(hostRes)
    host = hostBody.host

    const enrollRes = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: { authorization: `Bearer ${hostBody.enrollmentToken.plaintext}` },
      body: { platform: 'linux', arch: 'x64', agentVersion: '0.1.0' },
    })
    expect(enrollRes.status).toBe(201)
    hostToken = (await json(enrollRes)).hostToken
    expect(hostToken).toMatch(/^gft_hst_/)
  })

  afterAll(() => client.server.stop())

  test('rejects unauthenticated agent event streams', async () => {
    const res = await request(client.app, '/api/v1/agent/events')
    expect(res.status).toBe(401)
  })

  test('pushes connected and sync events to the enrolled host', async () => {
    const res = await request(client.app, '/api/v1/agent/events', {
      headers: { authorization: `Bearer ${hostToken}` },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(res.headers.get('x-accel-buffering')).toBe('no')

    const reader = res.body!.getReader()
    const connected = await readSse(reader, text => text.includes('"type":"connected"'))
    expect(connected).toContain(`"hostId":"${host.id}"`)

    // Renewing the granted certificate should notify this host immediately.
    const renewRes = await request(client.app, `/api/v1/admin/certificates/${certId}/renew`, {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(renewRes.status).toBe(200)

    const synced = await readSse(reader, text => text.includes('"type":"sync"'))
    expect(synced).toContain(`"certificateId":"${certId}"`)
    expect(synced).toContain('"reason":"renewed"')

    await reader.cancel()
  })
})

describe('Graft web UI static serving', () => {
  let client: Client
  let webDir: string

  beforeAll(async () => {
    webDir = mkdtempSync(join(tmpdir(), 'graft-web-'))
    mkdirSync(join(webDir, 'assets'), { recursive: true })
    writeFileSync(
      join(webDir, 'index.html'),
      '<!doctype html><html><body><div id="app">Graft</div></body></html>',
    )
    writeFileSync(join(webDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    writeFileSync(join(webDir, 'assets', 'app-abc123.js'), 'console.log("graft")')

    const server = await createServer({
      dbPath: ':memory:',
      masterKey: MASTER_KEY,
      dataDir: join(tmpdir(), 'graft-web-test'),
      startScheduler: false,
      webDir,
    })
    client = { server, app: server.app, cookie: null }
  })

  afterAll(() => {
    client.server.stop()
    rmSync(webDir, { recursive: true, force: true })
  })

  test('serves index.html with no-cache and security headers', async () => {
    const res = await request(client.app, '/')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('referrer-policy')).toBe('same-origin')
    expect(await res.text()).toContain('id="app"')
  })

  test('falls back to index.html for SPA deep links', async () => {
    const res = await request(client.app, '/certificates/cert_123')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(await res.text()).toContain('id="app"')

    const login = await request(client.app, '/login')
    expect(login.status).toBe(200)
    expect(await login.text()).toContain('id="app"')
  })

  test('serves hashed assets with immutable cache headers', async () => {
    const res = await request(client.app, '/assets/app-abc123.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await res.text()).toContain('console.log')
  })

  test('serves public files with a short cache lifetime', async () => {
    const res = await request(client.app, '/icon.svg')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(await res.text()).toContain('<svg')
  })

  test('returns 404 for missing assets instead of the SPA shell', async () => {
    const res = await request(client.app, '/assets/missing.js')
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).toContain('application/json')
    const body = await json(res)
    expect(body.error.code).toBe('NOT_FOUND')
  })

  test('unknown API routes still return JSON 404', async () => {
    const res = await request(client.app, '/api/v1/does-not-exist')
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).toContain('application/json')
    const body = await json(res)
    expect(body.error.code).toBe('NOT_FOUND')
    expect(body.error.message).toBe('Route not found')
  })

  test('path traversal cannot escape webDir', async () => {
    const literal = await request(client.app, '/../etc/passwd')
    expect([200, 404]).toContain(literal.status)
    expect(await literal.text()).not.toContain('root:')

    const encoded = await request(client.app, '/%2e%2e/package.json')
    expect([200, 404]).toContain(encoded.status)
    expect(await encoded.text()).not.toContain('"name": "graft"')

    const escaping = await request(client.app, '/%2e%2e%2fpackage.json')
    expect(escaping.status).toBe(404)
    expect((await json(escaping)).error.code).toBe('NOT_FOUND')
  })

  test('non-GET requests fall through to JSON 404', async () => {
    const res = await request(client.app, '/certificates/cert_123', { method: 'POST' })
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect((await json(res)).error.code).toBe('NOT_FOUND')
  })
})

describe('Graft web UI disabled', () => {
  let client: Client

  beforeAll(async () => {
    const server = await createServer({
      dbPath: ':memory:',
      masterKey: MASTER_KEY,
      dataDir: join(tmpdir(), 'graft-web-disabled-test'),
      startScheduler: false,
      webDir: null,
    })
    client = { server, app: server.app, cookie: null }
  })

  afterAll(() => client.server.stop())

  test('returns JSON 404 for GET / when webDir is null', async () => {
    const res = await request(client.app, '/')
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).toContain('application/json')
    const body = await json(res)
    expect(body.error.code).toBe('NOT_FOUND')
    expect(body.error.message).toBe('Route not found')
  })
})

describe('Graft embedded web UI', () => {
  const encoder = new TextEncoder()
  let client: Client
  let tempDir: string
  let assets: Map<string, string | Uint8Array>

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'graft-embedded-'))
    const iconPath = join(tempDir, 'icon.svg')
    writeFileSync(iconPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    assets = new Map<string, string | Uint8Array>([
      [
        '/index.html',
        encoder.encode('<!doctype html><div id="app">Embedded</div>'),
      ],
      ['/icon.svg', iconPath],
      [
        '/assets/index-abc.js',
        encoder.encode('console.log("embedded")'),
      ],
    ])
    const server = await createServer({
      dbPath: ':memory:',
      masterKey: MASTER_KEY,
      dataDir: join(tempDir, 'data'),
      startScheduler: false,
      // A directory without index.html makes the server use the embedded copy.
      webDir: join(tempDir, 'missing'),
      embeddedWebAssets: assets,
    })
    client = { server, app: server.app, cookie: null }
  })

  afterAll(() => {
    client.server.stop()
    rmSync(tempDir, { recursive: true, force: true })
  })

  test('serves the SPA shell for / and deep links', async () => {
    for (const path of ['/', '/index.html', '/certificates/cert_123']) {
      const res = await request(client.app, path)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      expect(res.headers.get('cache-control')).toBe('no-cache')
      expect(res.headers.get('x-frame-options')).toBe('DENY')
      expect(res.headers.get('referrer-policy')).toBe('same-origin')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await res.text()).toContain('Embedded')
    }
  })

  test('serves in-memory and file path assets with matching cache headers', async () => {
    const script = await request(client.app, '/assets/index-abc.js')
    expect(script.status).toBe(200)
    expect(script.headers.get('content-type')).toContain('javascript')
    expect(script.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await script.text()).toContain('embedded')

    const icon = await request(client.app, '/icon.svg')
    expect(icon.headers.get('content-type')).toContain('image/svg+xml')
    expect(icon.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(await icon.text()).toContain('<svg')

    const head = await request(client.app, '/assets/index-abc.js', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
  })

  test('returns 404 for missing assets, traversal, and unknown API routes', async () => {
    for (const path of [
      '/assets/missing.js',
      '/%2e%2e%2fpackage.json',
      '/..%5cpackage.json',
      '/api',
      '/api/v1/nope',
    ]) {
      const res = await request(client.app, path)
      expect(res.status).toBe(404)
      expect((await json(res)).error.code).toBe('NOT_FOUND')
    }
    const malformed = await request(client.app, '/%00')
    expect(malformed.status).toBe(400)
  })

  test('passes installer routes through', async () => {
    const sh = await request(client.app, '/install.sh')
    expect(sh.headers.get('content-type')).toContain('shellscript')
    const ps1 = await request(client.app, '/install.ps1')
    expect(await ps1.text()).toContain('Get-FileHash')
  })

  test('explicit webDir: null disables the embedded UI', async () => {
    const server = await createServer({
      dbPath: ':memory:',
      masterKey: MASTER_KEY,
      dataDir: join(tempDir, 'data-disabled'),
      startScheduler: false,
      webDir: null,
      embeddedWebAssets: assets,
    })
    const res = await request(server.app, '/')
    expect(res.status).toBe(404)
    expect(server.ctx.config.webDisabled).toBe(true)
    expect(server.ctx.config.embeddedWebAssets).toBeNull()
    server.stop()
  })
})

describe('Graft host grants never carry host-side deployment settings', () => {
  let tempDir: string

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'graft-legacy-'))
  })

  afterAll(() => rmSync(tempDir, { recursive: true, force: true }))

  test('ignores submitted and legacy stored install paths and reload hooks', async () => {
    const options = {
      dbPath: join(tempDir, 'graft.db'),
      dataDir: tempDir,
      masterKey: MASTER_KEY,
      startScheduler: false,
      webDir: null,
    }
    const first = await createServer(options)
    const setup = await request(first.app, '/api/v1/auth/setup', {
      method: 'POST',
      body: {
        username: 'admin',
        email: 'admin@example.com',
        password: 'supersecret1',
        publicUrl: 'http://localhost:4000',
        createLocalCa: true,
      },
    })
    const cookie = sessionCookie(setup)
    const issuerId = (await json(setup)).issuer.id
    const { certId } = await issueWildcard({ server: first, app: first.app, cookie }, issuerId)

    const submitted = {
      certificateId: certId,
      installPath: '/etc/ssl/submitted',
      reloadHooks: ['echo submitted'],
    }
    const created = await request(first.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie,
      body: {
        name: 'legacy-01',
        grants: [submitted],
      },
    })
    expect(created.status).toBe(201)
    const { host, enrollmentToken } = await json(created)
    const grantColumns = (first.db.query('PRAGMA table_info(host_grants)').all() as Array<{ name: string }>)
      .map(col => col.name)
    expect(grantColumns).not.toContain('install_path')
    expect(grantColumns).not.toContain('reload_hooks')
    first.stop()

    const server = await createServer(options)
    const enrolled = await request(server.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: { authorization: `Bearer ${enrollmentToken.plaintext}` },
      body: {},
    })
    expect(enrolled.status).toBe(201)
    const enrollBody = await json(enrolled)
    const headers = { authorization: `Bearer ${enrollBody.hostToken}` }
    const manifest = await request(server.app, '/api/v1/agent/certificates', { headers })
    const bundle = await request(server.app, `/api/v1/agent/certificates/${certId}/bundle`, { headers })
    const hostDetail = await request(server.app, `/api/v1/admin/hosts/${host.id}`, { cookie })
    const certDetail = await request(server.app, `/api/v1/admin/certificates/${certId}`, { cookie })

    const payloads = [
      JSON.stringify(enrollBody),
    ]
    for (const res of [
      manifest,
      bundle,
      hostDetail,
      certDetail,
    ]) {
      expect(res.status).toBe(200)
      payloads.push(await res.text())
    }
    for (const payload of payloads) {
      expect(payload).toContain(certId)
      expect(payload).not.toMatch(/installPath|reloadHooks|etc\/ssl|echo /)
    }

    const regranted = await request(server.app, `/api/v1/admin/hosts/${host.id}/grants`, {
      method: 'PUT',
      cookie,
      body: {
        grants: [submitted],
      },
    })
    expect(regranted.status).toBe(200)
    server.stop()
  })
})
