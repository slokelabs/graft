import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'bun:test'
import {
  createDnsProvider,
  createHttp01Store,
  generateLocalCa,
  getAcmeDirectoryUrl,
  issueWithLocalCa,
  ManualDnsRequiredError,
  parseCertChain,
} from './index'
import { withX509V3, x509 } from './x509-di'

x509.cryptoProvider.set(globalThis.crypto)

const activeServers: Array<{ stop: (closeActiveConnections?: boolean) => void }> = []

afterEach(() => {
  while (activeServers.length > 0) {
    activeServers.pop()?.stop(true)
  }
})

describe('Local CA & X.509 issuance', () => {
  test('generates an ECDSA P-256 Root CA with proper X.509 v3 constraints', async () => {
    const ca = await generateLocalCa({
      commonName: 'Graft Test Root CA',
      validityDays: 365,
    })

    expect(ca.certPem).toContain('-----BEGIN CERTIFICATE-----')
    expect(ca.privateKeyPem).toContain('-----BEGIN PRIVATE KEY-----')
    expect(ca.fingerprintSha256).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(ca.serial).toMatch(/^[0-9a-f]+$/)
    expect(ca.notAfter - ca.notBefore).toBe(365 * 86_400_000)

    const parsedCa = new x509.X509Certificate(ca.certPem)
    expect(parsedCa.subjectName.getField('CN')).toEqual(['Graft Test Root CA'])
    expect(await parsedCa.isSelfSigned()).toBe(true)

    const bc = parsedCa.getExtension(x509.BasicConstraintsExtension)
    expect(bc?.ca).toBe(true)
    expect(bc?.pathLength).toBe(1)
    expect(bc?.critical).toBe(true)

    const ku = parsedCa.getExtension(x509.KeyUsagesExtension)
    expect(ku?.critical).toBe(true)
    expect(
      ((ku?.usages ?? 0) & (x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign)) !== 0,
    ).toBe(true)

    const ski = parsedCa.getExtension(x509.SubjectKeyIdentifierExtension)
    expect(ski?.keyId).toBeTruthy()
  })

  test('issues wildcard *.example.com + example.com with ECDSA P-256 and verifies signature against CA', async () => {
    const ca = await generateLocalCa({ commonName: 'Graft Dev Root CA' })
    const otherCa = await generateLocalCa({ commonName: 'Unrelated Root CA' })

    const issued = await issueWithLocalCa({
      caCertPem: ca.certPem,
      caPrivateKeyPem: ca.privateKeyPem,
      commonName: '*.example.com',
      subjectAltNames: ['*.example.com', 'example.com'],
      keyType: 'ec-p256',
      validityDays: 90,
    })

    expect(issued.certPem).toContain('-----BEGIN CERTIFICATE-----')
    expect(issued.chainPem).toBe(ca.certPem)
    expect(issued.fullchainPem).toBe(`${issued.certPem}${issued.chainPem}`)
    expect(issued.privateKeyPem).toContain('-----BEGIN PRIVATE KEY-----')
    expect(issued.issuerCn).toBe('Graft Dev Root CA')
    expect(issued.fingerprintSha256).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(issued.serial).toMatch(/^[0-9a-f]+$/)
    expect(issued.notAfter - issued.notBefore).toBe(90 * 86_400_000)

    const leafCert = new x509.X509Certificate(issued.certPem)
    const caCert = new x509.X509Certificate(ca.certPem)
    const unrelatedCaCert = new x509.X509Certificate(otherCa.certPem)

    // Cryptographic verification against issuing CA succeeds
    expect(await leafCert.verify({ publicKey: caCert.publicKey })).toBe(true)
    // Cryptographic verification against an unrelated CA fails
    expect(await leafCert.verify({ publicKey: unrelatedCaCert.publicKey })).toBe(false)

    // Check SANs
    const sanExt = leafCert.getExtension(x509.SubjectAlternativeNameExtension)
    expect(sanExt).not.toBeNull()
    const sanValues = sanExt!.names.items.map(item => ({ type: item.type, value: item.value }))
    expect(sanValues).toEqual([
      { type: 'dns', value: '*.example.com' },
      { type: 'dns', value: 'example.com' },
    ])

    // Check extensions
    const bc = leafCert.getExtension(x509.BasicConstraintsExtension)
    expect(bc?.ca).toBe(false)

    const eku = leafCert.getExtension(x509.ExtendedKeyUsageExtension)
    expect(eku?.usages).toContain(x509.ExtendedKeyUsage.serverAuth)
    expect(eku?.usages).toContain(x509.ExtendedKeyUsage.clientAuth)

    const aki = leafCert.getExtension(x509.AuthorityKeyIdentifierExtension)
    const caSki = caCert.getExtension(x509.SubjectKeyIdentifierExtension)
    expect(aki?.keyId).toBe(caSki?.keyId)

    // Check parsed chain
    const parsedChain = await parseCertChain(issued.fullchainPem)
    expect(parsedChain).toHaveLength(2)
    expect(parsedChain[0]!.role).toBe('leaf')
    expect(parsedChain[0]!.serial).toBe(issued.serial)
    expect(parsedChain[0]!.fingerprintSha256).toBe(issued.fingerprintSha256)
    expect(parsedChain[0]!.keyAlgorithm).toBe('ECDSA P-256')
    expect(parsedChain[0]!.subject).toContain('CN=*.example.com')
    expect(parsedChain[0]!.issuer).toContain('CN=Graft Dev Root CA')

    expect(parsedChain[1]!.role).toBe('root')
    expect(parsedChain[1]!.serial).toBe(ca.serial)
    expect(parsedChain[1]!.fingerprintSha256).toBe(ca.fingerprintSha256)
    expect(parsedChain[1]!.keyAlgorithm).toBe('ECDSA P-256')
  })

  test('issues wildcard *.example.com + example.com with RSA-2048 and verifies signature against CA', async () => {
    const ca = await generateLocalCa({ commonName: 'Graft RSA Test CA' })

    const issued = await issueWithLocalCa({
      caCertPem: ca.certPem,
      caPrivateKeyPem: ca.privateKeyPem,
      commonName: '*.example.com',
      subjectAltNames: ['*.example.com', 'example.com'],
      keyType: 'rsa-2048',
      validityDays: 30,
    })

    const leafCert = new x509.X509Certificate(issued.certPem)
    const caCert = new x509.X509Certificate(ca.certPem)

    expect(await leafCert.verify({ publicKey: caCert.publicKey })).toBe(true)

    const sanExt = leafCert.getExtension(x509.SubjectAlternativeNameExtension)
    expect(sanExt?.names.items.map(n => n.value)).toEqual(['*.example.com', 'example.com'])

    expect(issued.chain).toHaveLength(2)
    expect(issued.chain[0]!.role).toBe('leaf')
    expect(issued.chain[0]!.keyAlgorithm).toBe('RSA 2048')
    expect(issued.chain[1]!.role).toBe('root')
  })
})

describe('HTTP-01 challenge store', () => {
  test('supports set, get, and delete', () => {
    const store = createHttp01Store()

    expect(store.get('token-1')).toBeUndefined()
    store.set('token-1', 'token-1.thumbprint-abc')
    expect(store.get('token-1')).toBe('token-1.thumbprint-abc')

    store.set('token-1', 'token-1.updated')
    expect(store.get('token-1')).toBe('token-1.updated')

    store.delete('token-1')
    expect(store.get('token-1')).toBeUndefined()
  })
})

describe('ACME directory URL mapping', () => {
  test('maps all issuer kinds properly', () => {
    expect(getAcmeDirectoryUrl('letsencrypt_prod')).toBe(
      'https://acme-v02.api.letsencrypt.org/directory',
    )
    expect(getAcmeDirectoryUrl('letsencrypt_staging')).toBe(
      'https://acme-staging-v02.api.letsencrypt.org/directory',
    )
    expect(getAcmeDirectoryUrl('zerossl')).toBe('https://acme.zerossl.com/v2/DV90')
    expect(getAcmeDirectoryUrl('custom_acme', 'https://acme.internal.local/directory')).toBe(
      'https://acme.internal.local/directory',
    )
    expect(getAcmeDirectoryUrl('custom_acme', null)).toBeNull()
    expect(getAcmeDirectoryUrl('local_ca')).toBeNull()
  })
})

describe('DNS providers', () => {
  test('webhook provider calls HTTP endpoint with JSON body and Bearer auth', async () => {
    const received: Array<{ auth: string | null, body: unknown }> = []

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const auth = req.headers.get('authorization')
        const body = await req.json()
        received.push({ auth, body })
        if (auth !== 'Bearer super-secret-token') {
          return new Response('unauthorized', { status: 401 })
        }
        return Response.json({ ok: true })
      },
    })
    activeServers.push(server)

    const webhookUrl = `http://127.0.0.1:${server.port}/dns-hook`
    const provider = createDnsProvider('webhook', {
      url: webhookUrl,
      secret: 'super-secret-token',
    })

    const testResult = await provider.test(['example.com'])
    expect(testResult.ok).toBe(true)
    expect(testResult.steps.length).toBeGreaterThanOrEqual(2)

    await provider.present('*.example.com', 'txt-challenge-value-123')
    await provider.cleanup('*.example.com', 'txt-challenge-value-123')

    expect(received).toEqual([
      {
        auth: 'Bearer super-secret-token',
        body: {
          action: 'test',
          fqdn: '_acme-challenge.example.com',
          domain: 'example.com',
          value: 'graft-dns-verify',
        },
      },
      {
        auth: 'Bearer super-secret-token',
        body: {
          action: 'present',
          fqdn: '_acme-challenge.example.com',
          domain: 'example.com',
          value: 'txt-challenge-value-123',
        },
      },
      {
        auth: 'Bearer super-secret-token',
        body: {
          action: 'cleanup',
          fqdn: '_acme-challenge.example.com',
          domain: 'example.com',
          value: 'txt-challenge-value-123',
        },
      },
    ])

    // Wrong secret should fail test() cleanly
    const badProvider = createDnsProvider('webhook', {
      url: webhookUrl,
      secret: 'wrong-secret',
    })
    const badResult = await badProvider.test(['example.com'])
    expect(badResult.ok).toBe(false)
  })

  test('manual provider validates cleanly and throws MANUAL_DNS_REQUIRED on present', async () => {
    const provider = createDnsProvider('manual', {})
    const testResult = await provider.test(['example.com'])
    expect(testResult.ok).toBe(true)

    let caught: unknown
    try {
      await provider.present('*.example.com', 'manual-txt-token-xyz')
    }
    catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(ManualDnsRequiredError)
    const manualErr = caught as ManualDnsRequiredError
    expect(manualErr.code).toBe('MANUAL_DNS_REQUIRED')
    expect(manualErr.message).toContain('MANUAL_DNS_REQUIRED')
    expect(manualErr.message).toContain('_acme-challenge.example.com')
    expect(manualErr.message).toContain('manual-txt-token-xyz')

    // cleanup resolves cleanly
    await provider.cleanup('*.example.com', 'manual-txt-token-xyz')
  })

  test('cloudflare provider creates, deletes, and verifies TXT records via v4 API', async () => {
    const records: Array<{ id: string, name: string, content: string }> = []

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (req.headers.get('authorization') !== 'Bearer cf-test-token') {
          return Response.json(
            {
              success: false,
              errors: [
                { code: 10000, message: 'Unauthorized' },
              ],
            },
            { status: 401 },
          )
        }
        if (url.pathname === '/user/tokens/verify') {
          return Response.json({
            success: true,
            result: { id: 'tok_1', status: 'active' },
          })
        }
        if (url.pathname === '/zones') {
          const name = url.searchParams.get('name')
          const result = !name || name === 'example.com'
            ? [
                { id: 'zone_123', name: 'example.com' },
              ]
            : []
          return Response.json({ success: true, result })
        }
        if (url.pathname === '/zones/zone_123/dns_records' && req.method === 'POST') {
          const body = (await req.json()) as { name: string, content: string }
          const rec = { id: `rec_${records.length + 1}`, name: body.name, content: body.content }
          records.push(rec)
          return Response.json({ success: true, result: rec })
        }
        if (url.pathname === '/zones/zone_123/dns_records' && req.method === 'GET') {
          const name = url.searchParams.get('name')
          return Response.json({
            success: true,
            result: records.filter(r => !name || r.name === name),
          })
        }
        if (url.pathname.startsWith('/zones/zone_123/dns_records/') && req.method === 'DELETE') {
          const id = url.pathname.split('/').pop()!
          const idx = records.findIndex(r => r.id === id)
          if (idx >= 0)
            records.splice(idx, 1)
          return Response.json({
            success: true,
            result: { id },
          })
        }
        return new Response('not found', { status: 404 })
      },
    })
    activeServers.push(server)

    const provider = createDnsProvider('cloudflare', {
      apiToken: 'cf-test-token',
      apiBaseUrl: `http://127.0.0.1:${server.port}`,
    })

    const testResult = await provider.test(['example.com'])
    expect(testResult.ok).toBe(true)

    await provider.present('*.example.com', 'cf-txt-value')
    expect(records).toHaveLength(1)
    expect(records[0]!.name).toBe('_acme-challenge.example.com')
    expect(records[0]!.content).toBe('cf-txt-value')

    await provider.cleanup('*.example.com', 'cf-txt-value')
    expect(records).toHaveLength(0)
  })

  test('route53 provider signs AWS SigV4 requests and upserts/deletes TXT records', async () => {
    const authHeaders: string[] = []
    let storedValues: string[] = []

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        const auth = req.headers.get('authorization') ?? ''
        authHeaders.push(auth)
        if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=AKIA_TEST/')) {
          return new Response('<ErrorResponse><Error><Message>Bad sig</Message></Error></ErrorResponse>', {
            status: 403,
          })
        }
        if (url.pathname === '/2013-04-01/hostedzone') {
          return new Response(
            '<ListHostedZonesResponse><HostedZones><HostedZone><Id>/hostedzone/Z12345</Id><Name>example.com.</Name></HostedZone></HostedZones></ListHostedZonesResponse>',
          )
        }
        if (url.pathname === '/2013-04-01/hostedzonesbyname') {
          return new Response(
            '<ListHostedZonesByNameResponse><HostedZones><HostedZone><Id>/hostedzone/Z12345</Id><Name>example.com.</Name></HostedZone></HostedZones></ListHostedZonesByNameResponse>',
          )
        }
        if (url.pathname === '/2013-04-01/hostedzone/Z12345/rrset' && req.method === 'GET') {
          if (storedValues.length === 0) {
            return new Response('<ListResourceRecordSetsResponse><ResourceRecordSets/></ListResourceRecordSetsResponse>')
          }
          const recs = storedValues.map(v => `<ResourceRecord><Value>"${v}"</Value></ResourceRecord>`).join('')
          return new Response(
            `<ListResourceRecordSetsResponse><ResourceRecordSets><ResourceRecordSet><Name>_acme-challenge.example.com.</Name><Type>TXT</Type><TTL>60</TTL><ResourceRecords>${recs}</ResourceRecords></ResourceRecordSet></ResourceRecordSets></ListResourceRecordSetsResponse>`,
          )
        }
        if (url.pathname === '/2013-04-01/hostedzone/Z12345/rrset' && req.method === 'POST') {
          const xml = await req.text()
          if (xml.includes('<Action>DELETE</Action>')) {
            storedValues = []
          }
          else {
            const vals: string[] = []
            const re = /<Value>&quot;([^&]+)&quot;<\/Value>/g
            for (const m of xml.matchAll(re)) {
              vals.push(m[1]!)
            }
            storedValues = vals
          }
          return new Response('<ChangeResourceRecordSetsResponse><ChangeInfo><Id>/change/C1</Id></ChangeInfo></ChangeResourceRecordSetsResponse>')
        }
        return new Response('not found', { status: 404 })
      },
    })
    activeServers.push(server)

    const provider = createDnsProvider('route53', {
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      endpoint: `http://127.0.0.1:${server.port}`,
    })

    const testResult = await provider.test(['example.com'])
    expect(testResult.ok).toBe(true)

    await provider.present('*.example.com', 'r53-val-1')
    expect(storedValues).toEqual(['r53-val-1'])

    await provider.cleanup('*.example.com', 'r53-val-1')
    expect(storedValues).toEqual([])
    expect(authHeaders.length).toBeGreaterThan(0)
  })

  test('alidns provider signs HMAC-SHA1 RPC requests for DescribeDomains, AddDomainRecord, DeleteSubDomainRecords', async () => {
    const actions: Array<{ action: string, params: Record<string, string> }> = []

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.text()
        const sp = new URLSearchParams(body)
        const action = sp.get('Action') ?? ''
        const signature = sp.get('Signature') ?? ''
        expect(signature.length).toBeGreaterThan(10)
        expect(sp.get('SignatureMethod')).toBe('HMAC-SHA1')

        const params: Record<string, string> = {}
        for (const [k, v] of sp.entries()) params[k] = v
        actions.push({ action, params })

        if (action === 'DescribeDomains') {
          return Response.json({
            Domains: {
              Domain: [
                { DomainName: 'example.com' },
              ],
            },
          })
        }
        if (action === 'AddDomainRecord') {
          return Response.json({ RecordId: 'ali_rec_1' })
        }
        if (action === 'DeleteSubDomainRecords') {
          return Response.json({ TotalCount: '1' })
        }
        return Response.json({ Code: 'UnknownAction', Message: action }, { status: 400 })
      },
    })
    activeServers.push(server)

    const provider = createDnsProvider('alidns', {
      accessKeyId: 'LTAI_TEST',
      accessKeySecret: 'ALI_SECRET',
      endpoint: `http://127.0.0.1:${server.port}`,
    })

    const testResult = await provider.test(['example.com'])
    expect(testResult.ok).toBe(true)

    await provider.present('sub.example.com', 'ali-txt-val')
    await provider.cleanup('sub.example.com', 'ali-txt-val')

    const addCall = actions.find(a => a.action === 'AddDomainRecord')
    expect(addCall?.params.DomainName).toBe('example.com')
    expect(addCall?.params.RR).toBe('_acme-challenge.sub')
    expect(addCall?.params.Type).toBe('TXT')
    expect(addCall?.params.Value).toBe('ali-txt-val')

    const delCall = actions.find(a => a.action === 'DeleteSubDomainRecords')
    expect(delCall?.params.DomainName).toBe('example.com')
    expect(delCall?.params.RR).toBe('_acme-challenge.sub')
    expect(delCall?.params.Type).toBe('TXT')
  })
})

const KEY_TYPES = [
  'ec-p256',
  'ec-p384',
  'rsa-2048',
  'rsa-4096',
] as const

function expectedKeyAlgorithm(keyType: (typeof KEY_TYPES)[number]): string {
  switch (keyType) {
    case 'ec-p256':
      return 'ECDSA P-256'
    case 'ec-p384':
      return 'ECDSA P-384'
    case 'rsa-2048':
      return 'RSA 2048'
    case 'rsa-4096':
      return 'RSA 4096'
  }
}

function issuerLinkBroken(links: Array<{ issuer: string, subject: string }>): boolean {
  return links.some((link, index) => {
    const parent = links[index + 1]
    return parent != null && link.issuer !== parent.subject
  })
}

describe('Local CA edge cases', () => {
  test('issues a leaf for every supported key algorithm', async () => {
    const ca = await generateLocalCa({ commonName: 'Algo Root CA', validityDays: 30 })
    const caCert = new x509.X509Certificate(ca.certPem)

    for (const keyType of KEY_TYPES) {
      const issued = await issueWithLocalCa({
        caCertPem: ca.certPem,
        caPrivateKeyPem: ca.privateKeyPem,
        commonName: `${keyType}.example.com`,
        subjectAltNames: [`${keyType}.example.com`],
        keyType,
        validityDays: 7,
      })
      const leaf = new x509.X509Certificate(issued.certPem)
      expect(await leaf.verify({ publicKey: caCert.publicKey }), keyType).toBe(true)
      expect(issued.chain[0]?.keyAlgorithm, keyType).toBe(expectedKeyAlgorithm(keyType))
      expect(issued.chain[0]?.role).toBe('leaf')
      expect(issued.chain[1]?.role).toBe('root')
    }
  }, 120_000)

  test('normalizes multi-SAN names and keeps apex, wildcard, and IP types', async () => {
    const ca = await generateLocalCa({ commonName: 'SAN Root CA', validityDays: 30 })
    const issued = await issueWithLocalCa({
      caCertPem: ca.certPem,
      caPrivateKeyPem: ca.privateKeyPem,
      commonName: 'EXAMPLE.com',
      subjectAltNames: [
        'Example.COM.',
        'EXAMPLE.com',
        '*.Example.COM',
        'api.EXAMPLE.com',
        '127.0.0.1',
        '[::1]',
      ],
      keyType: 'ec-p256',
      validityDays: 9,
    })

    const leaf = new x509.X509Certificate(issued.certPem)
    const sanExt = leaf.getExtension(x509.SubjectAlternativeNameExtension)
    expect(sanExt?.names.items.map(item => ({ type: item.type, value: item.value }))).toEqual([
      { type: 'dns', value: 'example.com' },
      { type: 'dns', value: '*.example.com' },
      { type: 'dns', value: 'api.example.com' },
      { type: 'ip', value: '127.0.0.1' },
      { type: 'ip', value: '::1' },
    ])
    expect(leaf.subject).toContain('CN=example.com')
  })

  test('parses a single cert, a linked chain, noise, and rejects garbage PEM', async () => {
    const ca = await generateLocalCa({ commonName: 'Parse Root CA', validityDays: 30 })
    const issued = await issueWithLocalCa({
      caCertPem: ca.certPem,
      caPrivateKeyPem: ca.privateKeyPem,
      commonName: 'app.example.com',
      subjectAltNames: ['app.example.com'],
      keyType: 'ec-p256',
      validityDays: 5,
    })

    const rootOnly = await parseCertChain(ca.certPem)
    expect(rootOnly.map(link => link.role)).toEqual(['root'])

    const leafOnly = await parseCertChain(issued.certPem)
    expect(leafOnly.map(link => link.role)).toEqual(['leaf'])

    const chain = await parseCertChain(`\n# comment\n\n${issued.fullchainPem.replace(/\n/g, '\r\n')}\n\n`)
    expect(chain.map(link => link.role)).toEqual(['leaf', 'root'])
    expect(issuerLinkBroken(chain)).toBe(false)
    expect(chain[0]?.issuer).toBe(chain[1]?.subject)

    expect(await parseCertChain('  \n\t\n')).toEqual([])
    await expect(parseCertChain('this is not a certificate')).rejects.toThrow(/PEM/)
    await expect(parseCertChain(
      '-----BEGIN CERTIFICATE-----\n!!!!not-base64!!!!\n-----END CERTIFICATE-----',
    )).rejects.toThrow()
  })

  test('detects a reversed chain, a mismatched issuer, expiry, and not-yet-valid', async () => {
    const ca = await generateLocalCa({ commonName: 'Order Root CA', validityDays: 30 })
    const other = await generateLocalCa({ commonName: 'Other Root CA', validityDays: 30 })
    const issued = await issueWithLocalCa({
      caCertPem: ca.certPem,
      caPrivateKeyPem: ca.privateKeyPem,
      commonName: 'order.example.com',
      subjectAltNames: ['order.example.com'],
      keyType: 'ec-p256',
      validityDays: 5,
    })

    const reversed = await parseCertChain(`${ca.certPem}\n${issued.certPem}`)
    expect(reversed.map(link => link.role)).toEqual(['root', 'leaf'])
    expect(issuerLinkBroken(reversed)).toBe(true)
    expect(reversed[1]?.issuer).toBe(reversed[0]?.subject)

    const mismatched = await parseCertChain(`${issued.certPem}${other.certPem}`)
    expect(mismatched.map(link => link.role)).toEqual(['leaf', 'root'])
    expect(issuerLinkBroken(mismatched)).toBe(true)
    expect(mismatched[0]?.issuer).not.toBe(mismatched[1]?.subject)

    const expiredPem = await selfSignedPem({
      commonName: 'Expired CA',
      notBefore: new Date(Date.now() - 10 * 86_400_000),
      notAfter: new Date(Date.now() - 2 * 86_400_000),
    })
    const expired = await parseCertChain(expiredPem)
    expect(expired[0]?.notAfter).toBeLessThanOrEqual(Date.now())

    const futurePem = await selfSignedPem({
      commonName: 'Future CA',
      notBefore: new Date(Date.now() + 2 * 86_400_000),
      notAfter: new Date(Date.now() + 10 * 86_400_000),
    })
    const future = await parseCertChain(futurePem)
    expect(future[0]?.notBefore).toBeGreaterThan(Date.now())
  })
})

async function selfSignedPem(opts: {
  commonName: string
  notBefore: Date
  notAfter: Date
}): Promise<string> {
  return withX509V3(async () => {
    const keys = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    ) as CryptoKeyPair
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: '01020304',
      name: [
        {
          CN: [opts.commonName],
        },
      ],
      notBefore: opts.notBefore,
      notAfter: opts.notAfter,
      signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
      keys,
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
      ],
    })
    return cert.toString('pem')
  })
}

describe('HTTP-01 challenge store edges', () => {
  test('isolates concurrent tokens and keeps them until delete', () => {
    const store = createHttp01Store()
    expect(store.get('missing')).toBeUndefined()

    store.set('alpha', 'alpha.key')
    store.set('beta', 'beta.key')
    store.set('alpha', 'alpha.replaced')

    expect(store.get('alpha')).toBe('alpha.replaced')
    expect(store.get('beta')).toBe('beta.key')

    store.delete('missing')
    store.delete('alpha')
    expect(store.get('alpha')).toBeUndefined()
    expect(store.get('beta')).toBe('beta.key')

    // The store has no TTL; a token stays until it is deleted.
    expect(store.get('beta')).toBe('beta.key')
  })
})

describe('DNS provider edges', () => {
  test('manual provider names the TXT record for apex, subdomain, and wildcard', async () => {
    const provider = createDnsProvider('manual', {})
    const cases: Array<[string, string]> = [
      ['example.com', '_acme-challenge.example.com'],
      ['www.example.com', '_acme-challenge.www.example.com'],
      ['*.example.com', '_acme-challenge.example.com'],
      ['*.Example.COM.', '_acme-challenge.example.com'],
    ]
    for (const [domain, fqdn] of cases) {
      await expect(provider.present(domain, 'txt-value')).rejects.toMatchObject({
        code: 'MANUAL_DNS_REQUIRED',
        fqdn,
        txtValue: 'txt-value',
      })
    }
    await provider.cleanup('*.example.com', 'txt-value')
    const ready = await provider.test([])
    expect(ready.ok).toBe(true)
  })

  test('rejects missing credentials before any network call', async () => {
    await withFetch(() => {
      throw new Error('fetch should not be called')
    }, async () => {
      const cloudflare = createDnsProvider('cloudflare', { apiToken: '   ' })
      expect((await cloudflare.test(['example.com'])).ok).toBe(false)
      await expect(cloudflare.present('example.com', 'v')).rejects.toThrow(/apiToken/)

      const route53 = createDnsProvider('route53', { accessKeyId: 'AKIA' })
      expect((await route53.test(['example.com'])).ok).toBe(false)
      await expect(route53.present('example.com', 'v')).rejects.toThrow(/accessKeyId/)

      const alidns = createDnsProvider('alidns', { accessKeySecret: 'secret' })
      expect((await alidns.test(['example.com'])).ok).toBe(false)
      await expect(alidns.present('example.com', 'v')).rejects.toThrow(/accessKeyId/)

      const webhook = createDnsProvider('webhook', { url: '   ' })
      expect((await webhook.test(['example.com'])).ok).toBe(false)
      await expect(webhook.present('example.com', 'v')).rejects.toThrow(/url/)

      const badScheme = createDnsProvider('webhook', { url: 'ftp://hooks.example/dns' })
      expect((await badScheme.test(['example.com'])).ok).toBe(false)

      const notUrl = createDnsProvider('webhook', { url: 'not a url' })
      expect((await notUrl.test(['example.com'])).ok).toBe(false)
    })
  })

  test('cloudflare present and cleanup use _acme-challenge and surface HTTP errors', async () => {
    const records: Array<{ id: string, name: string, content: string }> = []
    await withFetch(async (url, init) => {
      const method = init?.method ?? 'GET'
      if (method === 'POST' && url.includes('/dns_records')) {
        const body = JSON.parse(String(init?.body)) as { name: string, content: string }
        const rec = { id: `rec_${records.length + 1}`, name: body.name, content: body.content }
        records.push(rec)
        return Response.json({ success: true, result: rec })
      }
      if (method === 'GET' && url.includes('/dns_records')) {
        const name = new URL(url).searchParams.get('name')
        return Response.json({
          success: true,
          result: records.filter(rec => rec.name === name),
        })
      }
      if (method === 'DELETE') {
        const id = url.split('/').pop()
        const index = records.findIndex(rec => rec.id === id)
        if (index >= 0)
          records.splice(index, 1)
        return Response.json({
          success: true,
          result: { id },
        })
      }
      return Response.json({
        success: true,
        result: [
          { id: 'zone_1', name: 'example.com' },
        ],
      })
    }, async () => {
      const provider = createDnsProvider('cloudflare', {
        apiToken: 'cf-token',
        zoneId: 'zone_1',
        apiBaseUrl: 'https://cloudflare.test',
      })
      await provider.present('example.com', 'apex')
      await provider.present('www.example.com', 'sub')
      await provider.present('*.example.com', 'wild')
      expect(records.map(rec => rec.name)).toEqual([
        '_acme-challenge.example.com',
        '_acme-challenge.www.example.com',
        '_acme-challenge.example.com',
      ])
      await provider.cleanup('*.example.com', 'wild')
      expect(records.map(rec => rec.content)).toEqual(['apex', 'sub'])
    })

    await withFetch(async () => Response.json(
      {
        success: false,
        errors: [
          { code: 9109, message: 'nope' },
        ],
      },
      { status: 403 },
    ), async () => {
      const provider = createDnsProvider('cloudflare', {
        apiToken: 'cf-token',
        zoneId: 'zone_1',
        apiBaseUrl: 'https://cloudflare.test',
      })
      await expect(provider.present('example.com', 'v')).rejects.toThrow(/9109: nope/)
    })

    await withFetch(async () => new Response('unavailable', { status: 503, statusText: 'Service Unavailable' }), async () => {
      const provider = createDnsProvider('cloudflare', {
        apiToken: 'cf-token',
        zoneId: 'zone_1',
        apiBaseUrl: 'https://cloudflare.test',
      })
      await expect(provider.cleanup('example.com', 'v')).rejects.toThrow(/HTTP 503/)
    })
  })

  test('webhook present and cleanup post the challenge name and surface HTTP errors', async () => {
    const bodies: Array<Record<string, string>> = []
    await withFetch(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, string>)
      return new Response('', { status: 204 })
    }, async () => {
      const provider = createDnsProvider('webhook', {
        url: 'https://hooks.example/dns',
        secret: 'hook-secret',
      })
      await provider.present('example.com', 'apex')
      await provider.present('www.example.com', 'sub')
      await provider.present('*.Example.COM', 'wild')
      await provider.cleanup('*.example.com', 'wild')
    })
    expect(bodies.map(body => [
      body.action,
      body.fqdn,
      body.domain,
      body.value,
    ])).toEqual([
      [
        'present',
        '_acme-challenge.example.com',
        'example.com',
        'apex',
      ],
      [
        'present',
        '_acme-challenge.www.example.com',
        'www.example.com',
        'sub',
      ],
      [
        'present',
        '_acme-challenge.example.com',
        'example.com',
        'wild',
      ],
      [
        'cleanup',
        '_acme-challenge.example.com',
        'example.com',
        'wild',
      ],
    ])

    await withFetch(async () => new Response('denied', { status: 401, statusText: 'Unauthorized' }), async () => {
      const provider = createDnsProvider('webhook', { url: 'https://hooks.example/dns' })
      await expect(provider.present('example.com', 'v')).rejects.toThrow(/HTTP 401/)
    })

    await withFetch(async () => new Response('', { status: 500, statusText: 'Server Error' }), async () => {
      const provider = createDnsProvider('webhook', { url: 'https://hooks.example/dns' })
      await expect(provider.cleanup('www.example.com', 'v')).rejects.toThrow(/HTTP 500/)
    })
  })

  test('alidns record names follow the registered zone', async () => {
    const adds: Array<Record<string, string>> = []
    await withFetch(async (_url, init) => {
      const params = new URLSearchParams(String(init?.body))
      const action = params.get('Action')
      if (action === 'DescribeDomains') {
        const keyword = params.get('KeyWord')
        const domains = keyword === 'example.com'
          ? [
              { DomainName: 'example.com' },
            ]
          : []
        return Response.json({
          Domains: { Domain: domains },
        })
      }
      if (action === 'AddDomainRecord') {
        adds.push(Object.fromEntries(params.entries()))
        return Response.json({ RecordId: '1' })
      }
      return Response.json({ Code: 'No', Message: action ?? '' }, { status: 400 })
    }, async () => {
      const provider = createDnsProvider('alidns', {
        accessKeyId: 'LTAI',
        accessKeySecret: 'secret',
        endpoint: 'https://alidns.test',
      })
      await provider.present('example.com', 'apex')
      await provider.present('www.example.com', 'sub')
      await provider.present('*.example.com', 'wild')
    })
    expect(adds.map(call => [call.DomainName, call.RR, call.Value])).toEqual([
      ['example.com', '_acme-challenge', 'apex'],
      ['example.com', '_acme-challenge.www', 'sub'],
      ['example.com', '_acme-challenge', 'wild'],
    ])
  })
})

async function withFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  run: () => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url
    return handler(url, init)
  }) as typeof fetch
  try {
    await run()
  }
  finally {
    globalThis.fetch = original
  }
}

describe('single-file bun bundle', () => {
  test('issues a local certificate and builds an acme-client CSR from one bundle', async () => {
    const work = join(import.meta.dir, '../.bundle-work')
    rmSync(work, { recursive: true, force: true })
    mkdirSync(work, { recursive: true })
    const entry = join(work, 'entry.ts')
    const outfile = join(work, 'bundle.js')
    writeFileSync(entry, `
import { generateLocalCa, issueWithLocalCa } from '@graft/acme'
import * as acme from 'acme-client'

const ca = await generateLocalCa({ commonName: 'Bundle Root CA', validityDays: 30 })
const issued = await issueWithLocalCa({
  caCertPem: ca.certPem,
  caPrivateKeyPem: ca.privateKeyPem,
  commonName: 'app.example.com',
  subjectAltNames: ['app.example.com', '*.example.com'],
  keyType: 'ec-p256',
  validityDays: 7,
})
const key = await acme.crypto.createPrivateEcdsaKey('P-256')
const [, csr] = await acme.crypto.createCsr({
  commonName: 'app.example.com',
  altNames: ['app.example.com'],
}, key)
console.log(JSON.stringify({
  ok: true,
  caFp: ca.fingerprintSha256,
  serial: issued.serial,
  issuer: issued.issuerCn,
  csrBytes: csr.byteLength,
}))
`)
    try {
      const built = spawnSync('bun', [
        'build',
        entry,
        '--target=bun',
        '--outfile',
        outfile,
      ], {
        cwd: join(import.meta.dir, '../../..'),
        encoding: 'utf8',
      })
      if (built.status !== 0) {
        throw new Error(`bun build failed\n${built.stdout}\n${built.stderr}`)
      }
      const run = spawnSync('bun', [outfile], { encoding: 'utf8' })
      if (run.status !== 0) {
        throw new Error(`bundled entry failed\n${run.stdout}\n${run.stderr}`)
      }
      const line = run.stdout.trim().split('\n').at(-1) ?? ''
      const payload = JSON.parse(line) as {
        ok: boolean
        caFp: string
        serial: string
        issuer: string
        csrBytes: number
      }
      expect(payload.ok).toBe(true)
      expect(payload.caFp).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(payload.serial).toMatch(/^[0-9a-f]+$/)
      expect(payload.issuer).toBe('Bundle Root CA')
      expect(payload.csrBytes).toBeGreaterThan(0)
    }
    finally {
      rmSync(work, { recursive: true, force: true })
    }
  }, 60_000)
})
