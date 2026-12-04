import type { Hono } from 'hono'
import type { GraftServer } from '../src/app'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as acme from '@graft/acme'
import { createId } from '@graft/contract'
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { createServer } from '../src/app'
import { resolveConfig } from '../src/config'
import { decryptSecret, encryptSecret, sha256Hex } from '../src/crypto'
import { LOGIN_FAILURE_LIMIT, LOGIN_LOCKOUT_SECONDS } from '../src/http/auth-routes'
import { certRepo, renewalRepo, usersRepo } from '../src/repo'
import { sendWebhook } from '../src/services'

const MASTER_KEY = 'ab'.repeat(32)
const DAY_MS = 24 * 60 * 60 * 1000
const PRIVATE_MARKERS = [
  'BEGIN PRIVATE KEY',
  'BEGIN EC PRIVATE KEY',
  'BEGIN RSA PRIVATE KEY',
  'privateKey',
]
const PLANTED_SECRET = [
  '-----BEGIN PRIVATE KEY-----\nPLANTED',
  '-----BEGIN EC PRIVATE KEY-----\nPLANTED',
  '-----BEGIN RSA PRIVATE KEY-----\nPLANTED',
  '"privateKey":"PLANTED"',
].join('\n')

interface Client {
  server: GraftServer
  app: Hono
  cookie: string | null
  dataDir: string
}

interface HookHit {
  event: string
  payload: Record<string, unknown>
}

async function newClient(): Promise<Client> {
  const dataDir = mkdtempSync(join(tmpdir(), 'graft-edge-'))
  const server = await createServer({
    dbPath: ':memory:',
    masterKey: MASTER_KEY,
    dataDir,
    startScheduler: false,
    webDir: null,
  })
  return {
    server,
    app: server.app,
    cookie: null,
    dataDir,
  }
}

function stopClient(client: Client): void {
  client.server.stop()
  rmSync(client.dataDir, { recursive: true, force: true })
}

async function request(
  app: Hono,
  path: string,
  init: {
    method?: string
    body?: unknown
    cookie?: string | null
    headers?: Record<string, string>
    peerIp?: string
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
  const env = init.peerIp
    ? {
        requestIP: () => ({ address: init.peerIp }),
      }
    : undefined
  return app.request(path, { method: init.method ?? 'GET', headers, body: payload }, env)
}

function sessionCookie(res: Response): string | null {
  const sc = res.headers.get('set-cookie')
  if (!sc)
    return null
  const match = /graft_sid=([^;]+)/.exec(sc)
  return match ? match[1]! : null
}

async function json(res: Response): Promise<any> {
  return res.json()
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

async function setupClient(): Promise<{ client: Client, issuer: any }> {
  const client = await newClient()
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
  client.cookie = sessionCookie(setupRes)
  expect(client.cookie).toBeTruthy()
  return { client, issuer: setupBody.issuer }
}

async function issueCert(
  client: Client,
  issuerId: string,
  commonName: string,
  extra: Record<string, unknown> = {},
): Promise<any> {
  const res = await request(client.app, '/api/v1/admin/certificates', {
    method: 'POST',
    cookie: client.cookie,
    body: {
      name: commonName,
      subjectAltNames: [commonName],
      issuerId,
      challengeType: 'local',
      keyType: 'ec-p256',
      autoRenew: false,
      ...extra,
    },
  })
  expect(res.status).toBe(201)
  return (await json(res)).certificate
}

function backdateActive(client: Client, certId: string, notBefore: number, notAfter: number): void {
  const result = client.server.db.run(
    'UPDATE certificate_versions SET not_before = ?, not_after = ? WHERE certificate_id = ? AND status = \'active\'',
    [notBefore, notAfter, certId],
  )
  expect(result.changes).toBe(1)
}

function expiringWindow(now = Date.now()): { notBefore: number, notAfter: number } {
  return { notBefore: now - 80 * DAY_MS, notAfter: now + 10 * DAY_MS }
}

function versionCount(client: Client, certId: string): number {
  const row = client.server.db
    .query<{ max: number | null }, [string]>(
      'SELECT MAX(version_number) AS max FROM certificate_versions WHERE certificate_id = ?',
    )
    .get(certId)
  return row?.max ?? 0
}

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

async function drainSse(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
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
  }
  return buffer
}

function assertNoPrivateKeys(body: string, label: string): void {
  for (const marker of PRIVATE_MARKERS)
    expect(body, `${label} leaked ${marker}`).not.toContain(marker)
}

const ADMIN_WRITES: Array<[string, string]> = [
  ['POST', '/api/v1/admin/issuers'],
  ['DELETE', '/api/v1/admin/issuers/iss_missing'],
  ['POST', '/api/v1/admin/dns-providers'],
  ['PATCH', '/api/v1/admin/dns-providers/dns_missing'],
  ['POST', '/api/v1/admin/dns-providers/dns_missing/test'],
  ['DELETE', '/api/v1/admin/dns-providers/dns_missing'],
  ['POST', '/api/v1/admin/certificates'],
  ['POST', '/api/v1/admin/certificates/cert_missing/renew'],
  ['POST', '/api/v1/admin/certificates/cert_missing/revoke'],
  ['DELETE', '/api/v1/admin/certificates/cert_missing'],
  ['PUT', '/api/v1/admin/certificates/cert_missing/hosts'],
  ['POST', '/api/v1/admin/hosts'],
  ['PATCH', '/api/v1/admin/hosts/host_missing'],
  ['DELETE', '/api/v1/admin/hosts/host_missing'],
  ['PUT', '/api/v1/admin/hosts/host_missing/grants'],
  ['POST', '/api/v1/admin/tokens'],
  ['POST', '/api/v1/admin/tokens/tok_missing/revoke'],
  ['POST', '/api/v1/admin/tokens/tok_missing/rotate'],
  ['PATCH', '/api/v1/admin/settings'],
  ['POST', '/api/v1/admin/settings/test-webhook'],
  ['POST', '/api/v1/admin/settings/password'],
  ['POST', '/api/v1/admin/renewal/run'],
]

describe('auth, RBAC, and rate limiting', () => {
  let client: Client

  beforeAll(async () => {
    const setup = await setupClient()
    client = setup.client
  })

  afterAll(() => stopClient(client))

  test('wrong credentials return 401 INVALID_CREDENTIALS', async () => {
    const wrong = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'not-the-password' },
    })
    expect(wrong.status).toBe(401)
    expect((await json(wrong)).error.code).toBe('INVALID_CREDENTIALS')

    const unknown = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'nobody', password: 'not-the-password' },
    })
    expect(unknown.status).toBe(401)
    expect((await json(unknown)).error.code).toBe('INVALID_CREDENTIALS')

    const ok = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    expect(ok.status).toBe(200)
  })

  test('repeated login failures return 429 and Retry-After', async () => {
    for (let attempt = 1; attempt < LOGIN_FAILURE_LIMIT; attempt++) {
      const res = await request(client.app, '/api/v1/auth/login', {
        method: 'POST',
        body: { identifier: 'intruder', password: 'nope' },
      })
      expect(res.status, `attempt ${attempt}`).toBe(401)
      expect((await json(res)).error.code).toBe('INVALID_CREDENTIALS')
    }

    const limited = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'intruder', password: 'nope' },
    })
    expect(limited.status).toBe(429)
    expect((await json(limited)).error.code).toBe('RATE_LIMITED')
    const retryAfter = Number(limited.headers.get('retry-after'))
    expect(retryAfter).toBeGreaterThan(0)
    expect(retryAfter).toBeLessThanOrEqual(LOGIN_LOCKOUT_SECONDS)

    const again = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'intruder', password: 'nope' },
    })
    expect(again.status).toBe(429)
    expect(again.headers.get('retry-after')).toBeTruthy()

    const admin = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    expect(admin.status).toBe(200)
  })

  test('concurrent login requests share a limit per IP and case-insensitive identifier', async () => {
    const verify = spyOn(Bun.password, 'verify').mockImplementation(async () => {
      await Bun.sleep(25)
      return false
    })
    const headers = { 'x-forwarded-for': '192.0.2.10' }
    const peerIp = '127.0.0.1'
    try {
      const responses = await Promise.all(Array.from({ length: LOGIN_FAILURE_LIMIT + 3 }, () => (
        request(client.app, '/api/v1/auth/login', {
          method: 'POST',
          headers,
          peerIp,
          body: { identifier: 'admin', password: 'wrong-password' },
        })
      )))
      expect(verify).toHaveBeenCalledTimes(LOGIN_FAILURE_LIMIT)
      expect(responses.filter(res => res.status === 401)).toHaveLength(LOGIN_FAILURE_LIMIT - 1)
      expect(responses.filter(res => res.status === 429)).toHaveLength(4)
    }
    finally {
      verify.mockRestore()
    }

    const sameBucket = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      headers,
      peerIp,
      body: { identifier: 'ADMIN', password: 'wrong-password' },
    })
    expect(sameBucket.status).toBe(429)
    const otherIp = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '192.0.2.11' },
      peerIp,
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    expect(otherIp.status).toBe(200)

    const clock = spyOn(Date, 'now').mockReturnValue(Date.now() + LOGIN_LOCKOUT_SECONDS * 1000)
    try {
      const afterWindow = await request(client.app, '/api/v1/auth/login', {
        method: 'POST',
        headers,
        peerIp,
        body: { identifier: 'admin', password: 'supersecret1' },
      })
      expect(afterWindow.status).toBe(200)
    }
    finally {
      clock.mockRestore()
    }
  })

  test.each([
    ['with a non-loopback peer', '198.51.100.1'],
    ['without socket metadata', undefined],
  ])('direct login %s ignores rotating forwarded IPs', async (_label, peerIp) => {
    for (let attempt = 1; attempt <= LOGIN_FAILURE_LIMIT + 1; attempt++) {
      const res = await request(client.app, '/api/v1/auth/login', {
        method: 'POST',
        peerIp,
        headers: { 'x-forwarded-for': `203.0.113.${attempt}` },
        body: { identifier: 'direct-intruder', password: 'nope' },
      })
      expect(res.status).toBe(attempt < LOGIN_FAILURE_LIMIT
        ? 401
        : 429)
    }
  })

  test('proxied login attempts also share a per-identifier limit across client IPs', async () => {
    for (let attempt = 1; attempt <= 21; attempt++) {
      const res = await request(client.app, '/api/v1/auth/login', {
        method: 'POST',
        peerIp: '::ffff:127.0.0.1',
        headers: { 'x-forwarded-for': `192.0.2.1, 203.0.113.${attempt}` },
        body: { identifier: 'proxied-intruder', password: 'nope' },
      })
      expect(res.status).toBe(attempt < 20
        ? 401
        : 429)
    }
  })

  test('a password reset without a current session revokes every session for the user', async () => {
    const isolated = (await setupClient()).client
    try {
      const login = await request(isolated.app, '/api/v1/auth/login', {
        method: 'POST',
        body: { identifier: 'admin', password: 'supersecret1' },
      })
      expect(login.status).toBe(200)
      const { user } = await json(login)
      usersRepo.updatePassword(isolated.server.db, user.id, await Bun.password.hash('newsecret1'))
      for (const cookie of [
        isolated.cookie,
        sessionCookie(login),
      ]) {
        expect(cookie).toBeTruthy()
        const status = await request(isolated.app, '/api/v1/auth/status', { cookie })
        expect((await json(status)).authenticated).toBe(false)
      }
    }
    finally {
      stopClient(isolated)
    }
  })

  test('viewer API tokens can read admin collections and cannot mutate', async () => {
    const issued = await request(client.app, '/api/v1/admin/tokens', {
      method: 'POST',
      cookie: client.cookie,
      body: { type: 'api', label: 'readonly', scope: 'viewer' },
    })
    expect(issued.status).toBe(201)
    const tokenBody = await json(issued)
    expect(tokenBody.plaintext).toMatch(/^gft_api_/)
    expect(tokenBody.record.scope).toBe('viewer')
    const headers = bearer(tokenBody.plaintext)

    const reads = [
      '/api/v1/admin/overview',
      '/api/v1/admin/certificates',
      '/api/v1/admin/hosts',
      '/api/v1/admin/issuers',
      '/api/v1/admin/audit',
      '/api/v1/admin/settings',
    ]
    for (const path of reads) {
      const res = await request(client.app, path, { headers })
      expect(res.status, path).toBe(200)
    }

    for (const [method, path] of ADMIN_WRITES) {
      const res = await request(client.app, path, { method, headers, body: {} })
      expect(`${method} ${path} ${res.status}`).toBe(`${method} ${path} 403`)
      expect((await json(res)).error.code).toBe('FORBIDDEN')
    }
  })

  test('api tokens default to admin scope and can mutate', async () => {
    const issued = await request(client.app, '/api/v1/admin/tokens', {
      method: 'POST',
      cookie: client.cookie,
      body: { type: 'api', label: 'ci' },
    })
    expect(issued.status).toBe(201)
    const tokenBody = await json(issued)
    expect(tokenBody.record.scope).toBe('admin')
    const res = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      headers: bearer(tokenBody.plaintext),
      body: { name: 'from-admin-token' },
    })
    expect(res.status).toBe(201)
  })

  test('expired and revoked session cookies are rejected', async () => {
    const login = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    expect(login.status).toBe(200)
    const cookie = sessionCookie(login)
    expect(cookie).toBeTruthy()
    client.server.db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [
      Date.now() - 1000,
      sha256Hex(cookie!),
    ])
    const expired = await request(client.app, '/api/v1/admin/overview', { cookie })
    expect(expired.status).toBe(401)

    const relogin = await request(client.app, '/api/v1/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'supersecret1' },
    })
    const fresh = sessionCookie(relogin)
    expect(fresh).toBeTruthy()
    client.server.db.run('DELETE FROM sessions WHERE token_hash = ?', [
      sha256Hex(fresh!),
    ])
    const revoked = await request(client.app, '/api/v1/admin/overview', { cookie: fresh })
    expect(revoked.status).toBe(401)
  })

  test('revoked and expired API tokens are rejected', async () => {
    const issued = await request(client.app, '/api/v1/admin/tokens', {
      method: 'POST',
      cookie: client.cookie,
      body: { type: 'api', label: 'doomed' },
    })
    const { plaintext, record } = await json(issued)
    const ok = await request(client.app, '/api/v1/admin/overview', {
      headers: bearer(plaintext),
    })
    expect(ok.status).toBe(200)

    const revoke = await request(client.app, `/api/v1/admin/tokens/${record.id}/revoke`, {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(revoke.status).toBe(200)
    const afterRevoke = await request(client.app, '/api/v1/admin/overview', {
      headers: bearer(plaintext),
    })
    expect(afterRevoke.status).toBe(401)

    const expiring = await request(client.app, '/api/v1/admin/tokens', {
      method: 'POST',
      cookie: client.cookie,
      body: { type: 'api', label: 'short', expiresInSeconds: 3600 },
    })
    const expiringBody = await json(expiring)
    client.server.db.run('UPDATE tokens SET expires_at = ? WHERE id = ?', [
      Date.now() - 1000,
      expiringBody.record.id,
    ])
    const afterExpiry = await request(client.app, '/api/v1/admin/overview', {
      headers: bearer(expiringBody.plaintext),
    })
    expect(afterExpiry.status).toBe(401)
  })

  test('setup is rejected once an admin exists', async () => {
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
    expect((await json(res)).error.code).toBe('SETUP_COMPLETE')
  })
})

describe('private keys never appear in admin JSON', () => {
  let client: Client
  let issuer: any

  beforeAll(async () => {
    const setup = await setupClient()
    client = setup.client
    issuer = setup.issuer
  })

  afterAll(() => stopClient(client))

  test('overview, certificates, issuers, audit, and hosts omit key material', async () => {
    const certificate = await issueCert(client, issuer.id, 'secret.example.com')
    const hostRes = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'key-host',
        grants: [
          { certificateId: certificate.id },
        ],
      },
    })
    expect(hostRes.status).toBe(201)
    const hostId = (await json(hostRes)).host.id

    const dnsRes = await request(client.app, '/api/v1/admin/dns-providers', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'planted',
        type: 'manual',
        zones: ['example.com'],
        credentials: { token: PLANTED_SECRET },
      },
    })
    expect(dnsRes.status).toBe(201)

    const paths = [
      '/api/v1/admin/overview',
      '/api/v1/admin/certificates',
      `/api/v1/admin/certificates/${certificate.id}`,
      '/api/v1/admin/issuers',
      '/api/v1/admin/audit',
      '/api/v1/admin/hosts',
      `/api/v1/admin/hosts/${hostId}`,
      '/api/v1/admin/dns-providers',
      '/api/v1/admin/settings',
    ]
    for (const path of paths) {
      const res = await request(client.app, path, { cookie: client.cookie })
      expect(res.status, path).toBe(200)
      const text = await res.text()
      expect(text.length, path).toBeGreaterThan(0)
      assertNoPrivateKeys(text, path)
    }

    const detail = await request(client.app, `/api/v1/admin/certificates/${certificate.id}`, {
      cookie: client.cookie,
    })
    const detailBody = await json(detail)
    expect(detailBody.certificate.activeVersionDetail.certPem).toContain('BEGIN CERTIFICATE')
  })
})

describe('lifecycle and renewal conflicts', () => {
  let client: Client
  let issuer: any

  beforeAll(async () => {
    const setup = await setupClient()
    client = setup.client
    issuer = setup.issuer
  })

  afterAll(() => stopClient(client))

  test('deleting an in-use issuer or DNS provider returns 409 IN_USE', async () => {
    const first = await issueCert(client, issuer.id, 'one.example.com')
    const second = await issueCert(client, issuer.id, 'two.example.com')
    const issuerDelete = await request(client.app, `/api/v1/admin/issuers/${issuer.id}`, {
      method: 'DELETE',
      cookie: client.cookie,
    })
    expect(issuerDelete.status).toBe(409)
    const issuerBody = await json(issuerDelete)
    expect(issuerBody.error.code).toBe('IN_USE')
    expect(issuerBody.error.details.dependents).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, name: 'one.example.com', commonName: 'one.example.com' }),
      expect.objectContaining({ id: second.id, name: 'two.example.com', commonName: 'two.example.com' }),
    ]))

    const dnsRes = await request(client.app, '/api/v1/admin/dns-providers', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'held',
        type: 'manual',
        zones: ['held.example.com'],
        credentials: { token: 'x' },
      },
    })
    expect(dnsRes.status).toBe(201)
    const provider = (await json(dnsRes)).provider
    certRepo.create(client.server.db, {
      id: createId('certificate'),
      name: 'dns-held',
      commonName: 'held.example.com',
      subjectAltNames: ['held.example.com'],
      issuerId: issuer.id,
      dnsProviderId: provider.id,
      challengeType: 'dns-01',
      keyType: 'ec-p256',
      validityDays: 90,
      autoRenew: false,
    })
    const dnsDelete = await request(client.app, `/api/v1/admin/dns-providers/${provider.id}`, {
      method: 'DELETE',
      cookie: client.cookie,
    })
    expect(dnsDelete.status).toBe(409)
    const dnsBody = await json(dnsDelete)
    expect(dnsBody.error.code).toBe('IN_USE')
    expect(dnsBody.error.details.dependents).toEqual([
      expect.objectContaining({ name: 'dns-held', commonName: 'held.example.com' }),
    ])

    const freeRes = await request(client.app, '/api/v1/admin/dns-providers', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'free',
        type: 'manual',
        zones: [],
        credentials: {},
      },
    })
    const free = (await json(freeRes)).provider
    const freeDelete = await request(client.app, `/api/v1/admin/dns-providers/${free.id}`, {
      method: 'DELETE',
      cookie: client.cookie,
    })
    expect(freeDelete.status).toBe(200)
  })

  test('revoking or renewing a revoked or deleted certificate is rejected', async () => {
    const certificate = await issueCert(client, issuer.id, 'revoke.example.com')
    const revoke = await request(client.app, `/api/v1/admin/certificates/${certificate.id}/revoke`, {
      method: 'POST',
      cookie: client.cookie,
      body: { confirmDomain: 'revoke.example.com', reason: 'unspecified' },
    })
    expect(revoke.status).toBe(200)
    expect((await json(revoke)).certificate.validity).toBe('revoked')

    const again = await request(client.app, `/api/v1/admin/certificates/${certificate.id}/revoke`, {
      method: 'POST',
      cookie: client.cookie,
      body: { confirmDomain: 'revoke.example.com', reason: 'unspecified' },
    })
    expect(again.status).toBe(409)
    expect((await json(again)).error.code).toBe('CONFLICT')
    expect(versionCount(client, certificate.id)).toBe(1)

    const renew = await request(client.app, `/api/v1/admin/certificates/${certificate.id}/renew`, {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(renew.status).toBe(409)
    expect((await json(renew)).error.code).toBe('CONFLICT')
    expect(versionCount(client, certificate.id)).toBe(1)

    const deleted = await issueCert(client, issuer.id, 'gone.example.com')
    const remove = await request(client.app, `/api/v1/admin/certificates/${deleted.id}`, {
      method: 'DELETE',
      cookie: client.cookie,
    })
    expect(remove.status).toBe(200)
    const renewDeleted = await request(client.app, `/api/v1/admin/certificates/${deleted.id}/renew`, {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(renewDeleted.status).toBe(404)
    const revokeDeleted = await request(client.app, `/api/v1/admin/certificates/${deleted.id}/revoke`, {
      method: 'POST',
      cookie: client.cookie,
      body: { confirmDomain: 'gone.example.com' },
    })
    expect(revokeDeleted.status).toBe(404)
    expect(versionCount(client, deleted.id)).toBe(1)
  })

  test('a queued renewal does not reissue a revoked or deleted certificate', async () => {
    const revoked = await issueCert(client, issuer.id, 'queued-revoke.example.com', { autoRenew: true })
    renewalRepo.upsert(client.server.db, revoked.id, Date.now())
    const revoke = await request(client.app, `/api/v1/admin/certificates/${revoked.id}/revoke`, {
      method: 'POST',
      cookie: client.cookie,
      body: { confirmDomain: 'queued-revoke.example.com', reason: 'superseded' },
    })
    expect(revoke.status).toBe(200)

    const deleted = await issueCert(client, issuer.id, 'queued-delete.example.com', { autoRenew: true })
    renewalRepo.upsert(client.server.db, deleted.id, Date.now())
    expect((await request(client.app, `/api/v1/admin/certificates/${deleted.id}`, {
      method: 'DELETE',
      cookie: client.cookie,
    })).status).toBe(200)

    const sweep = await request(client.app, '/api/v1/admin/renewal/run', {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(sweep.status).toBe(200)
    expect(versionCount(client, revoked.id)).toBe(1)
    expect(versionCount(client, deleted.id)).toBe(1)

    for (const certId of [revoked.id, deleted.id]) {
      const jobs = client.server.db
        .query<{ status: string }, [string]>('SELECT status FROM renewal_jobs WHERE certificate_id = ?')
        .all(certId)
      expect(jobs.length).toBeGreaterThan(0)
      expect(jobs.every(job => job.status === 'done')).toBe(true)
    }
  })

  test('claimNext awards a due job once and reclaims it after its lease expires', async () => {
    const certificate = await issueCert(client, issuer.id, 'lease.example.com')
    const now = Date.now()
    renewalRepo.upsert(client.server.db, certificate.id, now)
    const claims = await Promise.all([
      Promise.resolve().then(() => renewalRepo.claimNext(client.server.db, 'worker-a', now)),
      Promise.resolve().then(() => renewalRepo.claimNext(client.server.db, 'worker-b', now)),
    ])
    const won = claims.filter(job => job !== null)
    expect(won).toHaveLength(1)
    const first = won[0]!
    expect(first.certificate_id).toBe(certificate.id)
    const leaseEnd = now + 5 * 60 * 1000
    expect(renewalRepo.claimNext(client.server.db, 'worker-c', leaseEnd)).toBeNull()

    const reclaimed = renewalRepo.claimNext(client.server.db, 'worker-c', leaseEnd + 1)
    expect(reclaimed).toMatchObject({
      id: first.id,
      status: 'running',
      attempts: 2,
      locked_by: 'worker-c',
      locked_at: leaseEnd + 1,
      started_at: leaseEnd + 1,
    })
    renewalRepo.complete(client.server.db, first, 'failed', 'stale worker')
    expect(client.server.db.query('SELECT status FROM renewal_jobs WHERE id = ?').get(first.id)).toEqual({ status: 'running' })
    renewalRepo.complete(client.server.db, reclaimed!, 'done', null)
  })

  test('manual renewal skips a still-running job after its lease expires', async () => {
    const certificate = await issueCert(client, issuer.id, 'slow-renewal.example.com')
    const issue = acme.issueWithLocalCa
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const renewal = spyOn(acme, 'issueWithLocalCa').mockImplementationOnce(async (options) => {
      started.resolve()
      await release.promise
      return issue(options)
    })
    const renew = () => request(client.app, `/api/v1/admin/certificates/${certificate.id}/renew`, {
      method: 'POST',
      cookie: client.cookie,
    })
    const first = renew()
    try {
      await Promise.race([
        started.promise,
        first.then(() => {
          throw new Error('Renewal finished before issuance started')
        }),
      ])
      client.server.db.run('UPDATE renewal_jobs SET locked_at = ? WHERE certificate_id = ?', [
        Date.now() - 5 * 60 * 1000 - 1,
        certificate.id,
      ])
      expect((await renew()).status).toBe(200)
      expect(renewal).toHaveBeenCalledTimes(1)
      expect(certRepo.versions(client.server.db, certificate.id)).toHaveLength(1)
      release.resolve()
      expect((await first).status).toBe(200)
      expect(certRepo.versions(client.server.db, certificate.id)).toHaveLength(2)
    }
    finally {
      release.resolve()
      await first
      renewal.mockRestore()
    }
  })

  test('server startup makes a persisted running renewal immediately claimable', async () => {
    const certificate = await issueCert(client, issuer.id, 'restart.example.com')
    const now = Date.now()
    renewalRepo.upsert(client.server.db, certificate.id, now)
    const running = renewalRepo.claimNext(client.server.db, 'stopped-worker', now)!
    expect(running.certificate_id).toBe(certificate.id)

    const dbPath = join(client.dataDir, 'restart.db')
    client.server.db.run('VACUUM INTO ?', [dbPath])
    renewalRepo.complete(client.server.db, running, 'done', null)
    const restarted = await createServer({
      dbPath,
      dataDir: client.dataDir,
      masterKey: MASTER_KEY,
      startScheduler: false,
      webDir: null,
    })
    try {
      const job = restarted.db.query('SELECT status, locked_at, locked_by FROM renewal_jobs WHERE id = ?').get(running.id)
      expect(job).toEqual({ status: 'pending', locked_at: null, locked_by: null })
      expect(renewalRepo.claimNext(restarted.db, restarted.ctx.instanceId, now)).toMatchObject({
        id: running.id,
        status: 'running',
        attempts: 2,
      })
    }
    finally {
      restarted.stop()
    }
  })
})

describe('agent enrollment, bundles, and SSE', () => {
  let client: Client
  let issuer: any
  let certId: string
  let grantedToken: string
  let otherToken: string
  let grantedHostId: string

  beforeAll(async () => {
    const setup = await setupClient()
    client = setup.client
    issuer = setup.issuer
    const certificate = await issueCert(client, issuer.id, 'agent.example.com')
    certId = certificate.id

    const granted = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'granted',
        grants: [
          { certificateId: certId },
        ],
      },
    })
    const grantedBody = await json(granted)
    grantedHostId = grantedBody.host.id
    const grantedEnroll = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: bearer(grantedBody.enrollmentToken.plaintext),
      body: { platform: 'linux', arch: 'x64', agentVersion: '0.1.0' },
    })
    expect(grantedEnroll.status).toBe(201)
    grantedToken = (await json(grantedEnroll)).hostToken

    const other = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: { name: 'ungranted' },
    })
    const otherBody = await json(other)
    const otherEnroll = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: bearer(otherBody.enrollmentToken.plaintext),
      body: {},
    })
    expect(otherEnroll.status).toBe(201)
    otherToken = (await json(otherEnroll)).hostToken
  })

  afterAll(() => stopClient(client))

  test('enrollment tokens are single-use and reject expired or revoked tokens', async () => {
    const once = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: { name: 'once' },
    })
    const onceBody = await json(once)
    const first = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: bearer(onceBody.enrollmentToken.plaintext),
      body: {},
    })
    expect(first.status).toBe(201)
    const second = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: bearer(onceBody.enrollmentToken.plaintext),
      body: {},
    })
    expect(second.status).toBe(401)

    const expiredHost = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: { name: 'expired-enroll' },
    })
    const expiredBody = await json(expiredHost)
    client.server.db.run('UPDATE tokens SET expires_at = ? WHERE id = ?', [
      Date.now() - 1000,
      expiredBody.enrollmentToken.record.id,
    ])
    const expired = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: bearer(expiredBody.enrollmentToken.plaintext),
      body: {},
    })
    expect(expired.status).toBe(401)

    const revokedHost = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: { name: 'revoked-enroll' },
    })
    const revokedBody = await json(revokedHost)
    const revoke = await request(
      client.app,
      `/api/v1/admin/tokens/${revokedBody.enrollmentToken.record.id}/revoke`,
      { method: 'POST', cookie: client.cookie },
    )
    expect(revoke.status).toBe(200)
    const revoked = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: bearer(revokedBody.enrollmentToken.plaintext),
      body: {},
    })
    expect(revoked.status).toBe(401)
  })

  test('a revoked host token is rejected on config, bundle, status, and events', async () => {
    const hostRes = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: {
        name: 'locked',
        grants: [
          { certificateId: certId },
        ],
      },
    })
    const hostBody = await json(hostRes)
    const enroll = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: bearer(hostBody.enrollmentToken.plaintext),
      body: {},
    })
    const hostToken = (await json(enroll)).hostToken
    const tokens = await request(client.app, `/api/v1/admin/tokens?hostId=${hostBody.host.id}`, {
      cookie: client.cookie,
    })
    const hostTokenRecord = (await json(tokens)).tokens.find((item: any) => item.type === 'host')
    expect(hostTokenRecord).toBeTruthy()
    expect((await request(client.app, `/api/v1/admin/tokens/${hostTokenRecord.id}/revoke`, {
      method: 'POST',
      cookie: client.cookie,
    })).status).toBe(200)

    const paths: Array<[string, string]> = [
      ['GET', '/api/v1/agent/config'],
      ['GET', '/api/v1/agent/certificates'],
      ['GET', `/api/v1/agent/certificates/${certId}/bundle`],
      ['POST', '/api/v1/agent/status'],
      ['GET', '/api/v1/agent/events'],
    ]
    for (const [method, path] of paths) {
      const res = await request(client.app, path, {
        method,
        headers: bearer(hostToken),
        body: method === 'POST'
          ? { certificates: [], hooks: [] }
          : undefined,
      })
      expect(`${method} ${path} ${res.status}`).toBe(`${method} ${path} 401`)
    }
  })

  test('a host without a grant cannot download the bundle', async () => {
    const res = await request(client.app, `/api/v1/agent/certificates/${certId}/bundle`, {
      headers: bearer(otherToken),
    })
    expect(res.status).toBe(403)
    expect((await json(res)).error.code).toBe('FORBIDDEN')
  })

  test('If-None-Match returns 304 or the full bundle with SHA-256 checksums', async () => {
    const first = await request(client.app, `/api/v1/agent/certificates/${certId}/bundle`, {
      headers: bearer(grantedToken),
    })
    expect(first.status).toBe(200)
    const etag = first.headers.get('etag')
    expect(etag).toBeTruthy()
    const bundle = await json(first)
    for (const name of [
      'certificate',
      'chain',
      'fullchain',
      'privateKey',
    ] as const) {
      const checksum = createHash('sha256').update(bundle.files[name]).digest('hex')
      expect(bundle.checksums[name]).toBe(checksum)
      expect(bundle.checksums[name]).toMatch(/^[0-9a-f]{64}$/)
    }
    expect(bundle.files.privateKey).toContain('PRIVATE KEY')

    const cached = await request(client.app, `/api/v1/agent/certificates/${certId}/bundle`, {
      headers: {
        ...bearer(grantedToken),
        'if-none-match': etag!,
      },
    })
    expect(cached.status).toBe(304)
    expect(await cached.text()).toBe('')
    expect(cached.headers.get('etag')).toBe(etag)

    const status = await request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: bearer(grantedToken),
      body: {
        certificates: [
          { certificateId: certId, fingerprint: bundle.fingerprint, status: 'not_modified' },
        ],
      },
    })
    expect(status.status).toBe(200)
    const cachedEvents = client.server.db.query(
      'SELECT http_status FROM pull_events WHERE host_id = ? AND certificate_id = ? AND event_type = \'not_modified\'',
    ).all(grantedHostId, certId)
    expect(cachedEvents).toEqual([
      { http_status: 304 },
    ])

    const mismatch = await request(client.app, `/api/v1/agent/certificates/${certId}/bundle`, {
      headers: {
        ...bearer(grantedToken),
        'if-none-match': '"sha256:deadbeef"',
      },
    })
    expect(mismatch.status).toBe(200)
    const fresh = await json(mismatch)
    expect(fresh.files.fullchain).toContain('BEGIN CERTIFICATE')
    expect(fresh.checksums.fullchain).toBe(createHash('sha256').update(fresh.files.fullchain).digest('hex'))
  })

  test('reports silent and multiple hooks, then clears hook results on a hookless deploy', async () => {
    const command = 'systemctl --no-block try-reload-or-restart nginx.service'
    const silent = {
      certificateId: certId,
      command,
      exitCode: 0,
      stdout: '',
      stderr: '',
    }
    const fingerprint = certRepo.activeVersion(client.server.db, certId)!.fingerprint_sha256
    const certificates = [
      { certificateId: certId, fingerprint, status: 'deployed' },
    ]
    const report = (hooks: Array<typeof silent>) => request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: bearer(grantedToken),
      body: { certificates, hooks },
    })
    const detail = async () => (await json(await request(client.app, `/api/v1/admin/hosts/${grantedHostId}`, {
      cookie: client.cookie,
    }))).host

    expect((await report([silent])).status).toBe(200)
    const silentHost = await detail()
    expect(silentHost.grants[0]).toMatchObject({ lastHookExitCode: 0, lastHookOutput: `$ ${command}` })
    expect(silentHost.recentEvents).toContainEqual(expect.objectContaining({
      eventType: 'hook_ok',
      message: `$ ${command}`,
    }))

    const firstFailure = '$ check-certificate [exit 2]\npartial output\nvalidation failed'
    const lastFailure = '$ validate-config [exit 7]\nconfig failed'
    expect((await report([
      {
        ...silent,
        command: 'check-certificate',
        exitCode: 2,
        stdout: '  partial output\n',
        stderr: '\nvalidation failed  ',
      },
      {
        ...silent,
        command: 'validate-config',
        exitCode: 7,
        stderr: 'config failed',
      },
      silent,
    ])).status).toBe(200)
    const multiHost = await detail()
    expect(multiHost.grants[0]).toMatchObject({
      lastHookExitCode: 7,
      lastHookOutput: `${firstFailure}\n\n${lastFailure}\n\n$ ${command}`,
    })
    expect(multiHost.recentEvents).toEqual(expect.arrayContaining([firstFailure, lastFailure].map(message => (
      expect.objectContaining({ eventType: 'hook_error', message })
    ))))

    expect((await report([])).status).toBe(200)
    expect((await detail()).grants[0]).toMatchObject({
      appliedFingerprint: fingerprint,
      lastHookExitCode: null,
      lastHookOutput: null,
    })
  })

  test.each([
    ['command', 16_385],
    ['stdout', 262_145],
    ['stderr', 262_145],
  ])('rejects oversized hook %s', async (field, length) => {
    const res = await request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: bearer(grantedToken),
      body: {
        hooks: [
          {
            certificateId: certId,
            command: 'reload-example',
            exitCode: 0,
            [field]: 'x'.repeat(length),
          },
        ],
      },
    })
    expect(res.status).toBe(400)
  })

  test('accepts and truncates CLI hook output containing truncation and timeout notes', async () => {
    const command = 'c'.repeat(4096)
    const stdout = 'x'.repeat(65_536)
    const stderr = 'y'.repeat(65_536)
    const res = await request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: bearer(grantedToken),
      body: {
        hooks: [
          {
            certificateId: certId,
            command: `${command}-extra`,
            exitCode: 124,
            stdout: `${stdout}\n...[truncated]`,
            stderr: `${stderr}\n...[truncated]\nHook timed out after 30000ms`,
          },
        ],
      },
    })
    expect(res.status).toBe(200)
    const host = (await json(await request(client.app, `/api/v1/admin/hosts/${grantedHostId}`, {
      cookie: client.cookie,
    }))).host
    expect(host.grants[0]).toMatchObject({
      lastHookExitCode: 124,
      lastHookOutput: `$ ${command} [exit 124]\n${stdout}\n${stderr}`,
    })
  })

  test('preserves a target deployment error alongside a successful target and hook', async () => {
    const res = await request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: bearer(grantedToken),
      body: {
        certificates: [
          { certificateId: certId, status: 'deploy_error', error: 'Could not install certificate' },
          { certificateId: certId, status: 'deployed' },
        ],
        hooks: [
          { certificateId: certId, command: 'reload-example', exitCode: 0 },
        ],
      },
    })
    expect(res.status).toBe(200)
    const host = (await json(await request(client.app, `/api/v1/admin/hosts/${grantedHostId}`, {
      cookie: client.cookie,
    }))).host
    expect(host.grants[0]).toMatchObject({
      lastHookExitCode: 1,
      lastHookOutput: 'Could not install certificate',
    })
    expect(host.recentEvents).toContainEqual(expect.objectContaining({
      eventType: 'hook_ok',
      message: '$ reload-example',
    }))
  })

  test('caps stored hook summaries while retaining individual event messages', async () => {
    const stdout = 'x'.repeat(65_536)
    const hooks = Array.from({ length: 5 }, (_, index) => ({
      certificateId: certId,
      command: `reload-example-${index}`,
      exitCode: index === 4
        ? 7
        : 0,
      stdout,
    }))
    const res = await request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: bearer(grantedToken),
      body: { hooks },
    })
    expect(res.status).toBe(200)
    const host = (await json(await request(client.app, `/api/v1/admin/hosts/${grantedHostId}`, {
      cookie: client.cookie,
    }))).host
    expect(host.grants[0].lastHookExitCode).toBe(7)
    expect(host.grants[0].lastHookOutput.length).toBeLessThanOrEqual(256 * 1024)
    expect(host.grants[0].lastHookOutput).toEndWith('[hook output truncated]')
    expect(host.recentEvents).toContainEqual(expect.objectContaining({
      eventType: 'hook_error',
      message: `$ reload-example-4 [exit 7]\n${stdout}`,
    }))
  })

  test('certificate sync is delivered only to hosts granted that certificate', async () => {
    const grantedStream = await request(client.app, '/api/v1/agent/events', {
      headers: bearer(grantedToken),
    })
    const otherStream = await request(client.app, '/api/v1/agent/events', {
      headers: bearer(otherToken),
    })
    expect(grantedStream.status).toBe(200)
    expect(otherStream.status).toBe(200)
    const grantedReader = grantedStream.body!.getReader()
    const otherReader = otherStream.body!.getReader()
    try {
      const grantedConnected = await readSse(grantedReader, text => text.includes('"type":"connected"'))
      expect(grantedConnected).toContain(grantedHostId)
      await readSse(otherReader, text => text.includes('"type":"connected"'))

      const renew = await request(client.app, `/api/v1/admin/certificates/${certId}/renew`, {
        method: 'POST',
        cookie: client.cookie,
      })
      expect(renew.status).toBe(200)

      const sync = await readSse(grantedReader, text => text.includes('"type":"sync"'))
      expect(sync).toContain(`"certificateId":"${certId}"`)
      expect(sync).toContain('"reason":"renewed"')

      const leaked = await drainSse(otherReader, 300)
      expect(leaked).not.toContain('"type":"sync"')
      expect(leaked).not.toContain(certId)
    }
    finally {
      await grantedReader.cancel()
      await otherReader.cancel()
    }
  }, 20_000)
})

test('notification and test webhooks time out when the endpoint hangs', async () => {
  const { client } = await setupClient()
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal)
  const timeout = spyOn(AbortSignal, 'timeout').mockImplementation(() => originalTimeout(1))
  const hangUntilAborted = async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const signal = init?.signal
    if (!signal)
      throw new Error('missing webhook timeout signal')
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }
  const webhookFetch = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(hangUntilAborted, { preconnect: fetch.preconnect }))
  try {
    const settings = await request(client.app, '/api/v1/admin/settings', {
      method: 'PATCH',
      cookie: client.cookie,
      body: {
        webhookUrl: 'https://hooks.example.com/graft',
        webhookEvents: ['host.apply_failed'],
      },
    })
    expect(settings.status).toBe(200)
    expect(await sendWebhook(client.server.ctx, 'host.apply_failed', {})).toBe('failed')
    const res = await request(client.app, '/api/v1/admin/settings/test-webhook', {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(await json(res)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/timed out/i),
    })
    expect(timeout.mock.calls).toEqual([
      [10_000],
      [10_000],
    ])
    expect(webhookFetch).toHaveBeenCalledTimes(2)
  }
  finally {
    webhookFetch.mockRestore()
    timeout.mockRestore()
    stopClient(client)
  }
})

describe('scheduled webhooks', () => {
  let client: Client
  let issuer: any
  let hits: HookHit[]
  let hook: ReturnType<typeof Bun.serve>

  beforeAll(async () => {
    hits = []
    hook = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as { event: string, payload: Record<string, unknown> }
        hits.push({ event: body.event, payload: body.payload })
        return new Response('ok')
      },
    })
    const setup = await setupClient()
    client = setup.client
    issuer = setup.issuer
    const settings = await request(client.app, '/api/v1/admin/settings', {
      method: 'PATCH',
      cookie: client.cookie,
      body: {
        webhookUrl: `http://127.0.0.1:${hook.port}/hook`,
        webhookEvents: ['certificate.expiring', 'host.silent'],
      },
    })
    expect(settings.status).toBe(200)
  })

  afterAll(() => {
    hook.stop(true)
    stopClient(client)
  })

  async function sweep(): Promise<void> {
    const res = await request(client.app, '/api/v1/admin/renewal/run', {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(res.status).toBe(200)
  }

  function eventsSince(since: number, event: string): HookHit[] {
    return hits.slice(since).filter(hit => hit.event === event)
  }

  test('certificate.expiring fires once per active version and skips revoked or deleted certs', async () => {
    const certificate = await issueCert(client, issuer.id, 'expiring.example.com')
    const window = expiringWindow()
    backdateActive(client, certificate.id, window.notBefore, window.notAfter)
    const detail = await request(client.app, `/api/v1/admin/certificates/${certificate.id}`, {
      cookie: client.cookie,
    })
    expect((await json(detail)).certificate.validity).toBe('expiring')

    const since = hits.length
    await sweep()
    const first = eventsSince(since, 'certificate.expiring')
    expect(first).toHaveLength(1)
    expect(first[0]!.payload).toMatchObject({
      certificateId: certificate.id,
      name: 'expiring.example.com',
      commonName: 'expiring.example.com',
      notAfter: window.notAfter,
    })
    await sweep()
    expect(eventsSince(since, 'certificate.expiring')).toHaveLength(1)

    const renew = await request(client.app, `/api/v1/admin/certificates/${certificate.id}/renew`, {
      method: 'POST',
      cookie: client.cookie,
    })
    expect(renew.status).toBe(200)
    const next = expiringWindow()
    backdateActive(client, certificate.id, next.notBefore, next.notAfter)
    const afterRenew = hits.length
    await sweep()
    const second = eventsSince(afterRenew, 'certificate.expiring')
    expect(second).toHaveLength(1)
    expect(second[0]!.payload.notAfter).toBe(next.notAfter)
    await sweep()
    expect(eventsSince(afterRenew, 'certificate.expiring')).toHaveLength(1)

    const revoked = await issueCert(client, issuer.id, 'revoked-expiring.example.com')
    const revokedWindow = expiringWindow()
    backdateActive(client, revoked.id, revokedWindow.notBefore, revokedWindow.notAfter)
    expect((await request(client.app, `/api/v1/admin/certificates/${revoked.id}/revoke`, {
      method: 'POST',
      cookie: client.cookie,
      body: { confirmDomain: 'revoked-expiring.example.com', reason: 'cessation_of_operation' },
    })).status).toBe(200)

    const deleted = await issueCert(client, issuer.id, 'deleted-expiring.example.com')
    const deletedWindow = expiringWindow()
    backdateActive(client, deleted.id, deletedWindow.notBefore, deletedWindow.notAfter)
    expect((await request(client.app, `/api/v1/admin/certificates/${deleted.id}`, {
      method: 'DELETE',
      cookie: client.cookie,
    })).status).toBe(200)

    const skippedFrom = hits.length
    await sweep()
    const skipped = eventsSince(skippedFrom, 'certificate.expiring')
    expect(skipped.some(hit => hit.payload.certificateId === revoked.id)).toBe(false)
    expect(skipped.some(hit => hit.payload.certificateId === deleted.id)).toBe(false)
  }, 20_000)

  test('host.silent fires once per silent episode and resets after check-in', async () => {
    const hostRes = await request(client.app, '/api/v1/admin/hosts', {
      method: 'POST',
      cookie: client.cookie,
      body: { name: 'quiet-1' },
    })
    expect(hostRes.status).toBe(201)
    const hostBody = await json(hostRes)
    const enroll = await request(client.app, '/api/v1/agent/enroll', {
      method: 'POST',
      headers: bearer(hostBody.enrollmentToken.plaintext),
      body: { platform: 'linux', arch: 'x64' },
    })
    expect(enroll.status).toBe(201)
    const hostToken = (await json(enroll)).hostToken

    const silence = (hostId: string) => {
      const lastSeenAt = Date.now() - DAY_MS
      client.server.db.run('UPDATE hosts SET last_seen_at = ? WHERE id = ?', [lastSeenAt, hostId])
      return lastSeenAt
    }
    const lastSeenAt = silence(hostBody.host.id)
    const listed = await request(client.app, '/api/v1/admin/hosts', { cookie: client.cookie })
    const silent = (await json(listed)).hosts.find((host: any) => host.id === hostBody.host.id)
    expect(silent.syncState).toBe('silent')

    const since = hits.length
    await sweep()
    const first = eventsSince(since, 'host.silent')
    expect(first).toHaveLength(1)
    expect(first[0]!.payload).toMatchObject({
      hostId: hostBody.host.id,
      name: 'quiet-1',
      lastSeenAt,
    })
    await sweep()
    expect(eventsSince(since, 'host.silent')).toHaveLength(1)

    const checkin = await request(client.app, '/api/v1/agent/status', {
      method: 'POST',
      headers: bearer(hostToken),
      body: { certificates: [], hooks: [] },
    })
    expect(checkin.status).toBe(200)
    const seen = await request(client.app, `/api/v1/admin/hosts/${hostBody.host.id}`, {
      cookie: client.cookie,
    })
    expect((await json(seen)).host.syncState).not.toBe('silent')

    const nextSeen = silence(hostBody.host.id)
    const againFrom = hits.length
    await sweep()
    const second = eventsSince(againFrom, 'host.silent')
    expect(second).toHaveLength(1)
    expect(second[0]!.payload.lastSeenAt).toBe(nextSeen)
    await sweep()
    expect(eventsSince(againFrom, 'host.silent')).toHaveLength(1)
  }, 20_000)
})

describe('SPA static serving edge cases', () => {
  let client: Client
  let webDir: string
  const canary = 'CANARY_PACKAGE_LEAK'

  beforeAll(async () => {
    const parent = mkdtempSync(join(tmpdir(), 'graft-spa-'))
    webDir = join(parent, 'web')
    mkdirSync(join(webDir, 'assets'), { recursive: true })
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body><div id="app">Graft</div></body></html>')
    writeFileSync(join(webDir, 'assets', 'app-abc123.js'), 'console.log("graft")')
    writeFileSync(join(parent, 'package.json'), `{"name":"${canary}"}`)
    const server = await createServer({
      dbPath: ':memory:',
      masterKey: MASTER_KEY,
      dataDir: mkdtempSync(join(tmpdir(), 'graft-spa-data-')),
      startScheduler: false,
      webDir,
    })
    client = {
      server,
      app: server.app,
      cookie: null,
      dataDir: server.ctx.config.dataDir,
    }
  })

  afterAll(() => {
    client.server.stop()
    rmSync(client.dataDir, { recursive: true, force: true })
    rmSync(dirname(webDir), { recursive: true, force: true })
  })

  test('encoded and backslash traversal cannot escape webDir', async () => {
    const encoded = await request(client.app, '/%2e%2e/package.json')
    expect([200, 404]).toContain(encoded.status)
    expect(await encoded.text()).not.toContain(canary)

    const backslash = await request(client.app, '/%2e%2e%5cpackage.json')
    expect(backslash.status).toBe(404)
    expect(backslash.headers.get('content-type')).toContain('application/json')
    expect(await backslash.text()).not.toContain(canary)

    const slash = await request(client.app, '/%2e%2e%2fpackage.json')
    expect(slash.status).toBe(404)
    expect(await slash.text()).not.toContain(canary)
  })

  test('NUL bytes and malformed percent-encoding return 400', async () => {
    const nul = await request(client.app, '/%00')
    expect(nul.status).toBe(400)
    expect((await json(nul)).error.code).toBe('BAD_REQUEST')

    const malformed = await request(client.app, '/%E0%A4%A')
    expect(malformed.status).toBe(400)
    expect((await json(malformed)).error.code).toBe('BAD_REQUEST')
  })

  test('HEAD returns headers and an empty body', async () => {
    const root = await request(client.app, '/', { method: 'HEAD' })
    expect(root.status).toBe(200)
    expect(root.headers.get('content-type')).toContain('text/html')
    expect(root.headers.get('x-frame-options')).toBe('DENY')
    expect(await root.text()).toBe('')

    const asset = await request(client.app, '/assets/app-abc123.js', { method: 'HEAD' })
    expect(asset.status).toBe(200)
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await asset.text()).toBe('')
  })

  test('POST to a UI route and unknown /api paths return JSON 404', async () => {
    const ui = await request(client.app, '/some-ui-route', {
      method: 'POST',
      body: { nope: true },
    })
    expect(ui.status).toBe(404)
    expect(ui.headers.get('content-type')).toContain('application/json')
    const uiText = await ui.text()
    expect(uiText).not.toContain('<html')
    expect(uiText).not.toContain('<!doctype')
    expect(JSON.parse(uiText).error.code).toBe('NOT_FOUND')

    for (const method of ['GET', 'POST'] as const) {
      const res = await request(client.app, '/api/anything', { method })
      expect(res.status, method).toBe(404)
      expect(res.headers.get('content-type')).toContain('application/json')
      expect((await json(res)).error.code).toBe('NOT_FOUND')
    }
  })
})

describe('crypto and master key edge cases', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'graft-key-'))

  afterAll(() => rmSync(dataDir, { recursive: true, force: true }))

  test('resolveConfig rejects invalid master keys and accepts 32-byte base64', () => {
    const invalid = [
      'abcd',
      'ab'.repeat(16),
      'zz'.repeat(32),
      '!!!not-base64!!!',
      Buffer.from(new Uint8Array(16)).toString('base64'),
      Buffer.from(new Uint8Array(31)).toString('base64'),
      Buffer.from(new Uint8Array(33)).toString('base64'),
    ]
    for (const masterKey of invalid) {
      expect(() => resolveConfig({
        masterKey,
        dataDir,
        dbPath: ':memory:',
        webDir: null,
        startScheduler: false,
      }), masterKey).toThrow(/Invalid masterKey/)
    }

    const raw = new Uint8Array(32)
    crypto.getRandomValues(raw)
    const resolved = resolveConfig({
      masterKey: Buffer.from(raw).toString('base64'),
      dataDir,
      dbPath: ':memory:',
      webDir: null,
      startScheduler: false,
    })
    expect(Buffer.from(resolved.masterKey).equals(Buffer.from(raw))).toBe(true)
  })

  test('tampered ciphertext and malformed blobs fail decryption', () => {
    const key = new Uint8Array(32)
    crypto.getRandomValues(key)
    const blob = encryptSecret(key, '-----BEGIN PRIVATE KEY-----\nsecret')
    expect(decryptSecret(key, blob)).toContain('BEGIN PRIVATE KEY')

    const parts = blob.split(':')
    const ciphertext = Buffer.from(parts[3]!, 'base64')
    ciphertext[0] = ciphertext[0]! ^ 0xFF
    parts[3] = ciphertext.toString('base64')
    expect(() => decryptSecret(key, parts.join(':'))).toThrow(/Failed to decrypt secret/)

    const tagParts = blob.split(':')
    const tag = Buffer.from(tagParts[2]!, 'base64')
    tag[0] = tag[0]! ^ 0xFF
    tagParts[2] = tag.toString('base64')
    expect(() => decryptSecret(key, tagParts.join(':'))).toThrow(/Failed to decrypt secret/)

    const other = new Uint8Array(32)
    other[0] = key[0]! ^ 0xFF
    expect(() => decryptSecret(other, blob)).toThrow(/Failed to decrypt secret/)

    expect(() => decryptSecret(key, 'nope')).toThrow(/Unsupported encrypted secret format/)
    expect(() => decryptSecret(key, 'v2:aa:bb:cc')).toThrow(/Unsupported encrypted secret format/)
    expect(() => decryptSecret(key, 'v1:only-two')).toThrow(/Unsupported encrypted secret format/)
  })
})
