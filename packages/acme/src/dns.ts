import type { DnsProviderType } from '@graft/contract'
import type { DnsProvider, DnsProviderTestResult, DnsProviderTestStep } from './types'
import { createHash, createHmac, randomUUID } from 'node:crypto'

export class ManualDnsRequiredError extends Error {
  readonly code = 'MANUAL_DNS_REQUIRED'
  readonly fqdn: string
  readonly txtValue: string

  constructor(fqdn: string, txtValue: string) {
    super(
      `MANUAL_DNS_REQUIRED: Create a TXT record for "${fqdn}" with value "${txtValue}" and retry issuance once propagated.`,
    )
    this.name = 'ManualDnsRequiredError'
    this.fqdn = fqdn
    this.txtValue = txtValue
  }
}

function normalizeDomain(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^\*\./, '')
    .replace(/\.+$/, '')
}

function challengeFqdn(domain: string): { baseDomain: string, fqdn: string } {
  const baseDomain = normalizeDomain(domain)
  return {
    baseDomain,
    fqdn: `_acme-challenge.${baseDomain}`,
  }
}

function candidateZones(domain: string): string[] {
  const normalized = normalizeDomain(domain)
  const labels = normalized.split('.').filter(Boolean)
  const zones: string[] = []
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.')
    if (labels.length - i >= 2 || labels.length === 1) {
      zones.push(candidate)
    }
  }
  return zones
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function stripTxtQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

// --- Cloudflare Provider ---

interface CloudflareApiEnvelope<T> {
  success: boolean
  errors?: Array<{ code: number, message: string }>
  result?: T
}

function createCloudflareProvider(credentials: Record<string, string>): DnsProvider {
  const apiToken = (
    credentials.apiToken
    ?? credentials.api_token
    ?? credentials.token
    ?? ''
  ).trim()
  const configuredZoneId = (credentials.zoneId ?? credentials.zone_id ?? '').trim()
  const apiBase = (
    credentials.apiBaseUrl
    ?? credentials.api_base_url
    ?? 'https://api.cloudflare.com/client/v4'
  ).replace(/\/+$/, '')

  async function cfRequest<T>(path: string, init?: RequestInit): Promise<CloudflareApiEnvelope<T>> {
    if (!apiToken) {
      throw new Error('Cloudflare DNS provider requires an apiToken credential')
    }
    const res = await fetch(`${apiBase}${path}`, {
      ...init,
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })
    const body = (await res.json().catch(() => null)) as CloudflareApiEnvelope<T> | null
    if (!res.ok || !body?.success) {
      const errDetail
        = body?.errors?.map(e => `${e.code}: ${e.message}`).join('; ')
          || `HTTP ${res.status} ${res.statusText}`
      throw new Error(`Cloudflare API error (${path}): ${errDetail}`)
    }
    return body
  }

  async function findZoneId(domain: string): Promise<string> {
    if (configuredZoneId)
      return configuredZoneId
    for (const candidate of candidateZones(domain)) {
      const data = await cfRequest<Array<{ id: string, name: string }>>(
        `/zones?name=${encodeURIComponent(candidate)}&status=active`,
      )
      const match = data.result?.find(z => z.name.toLowerCase() === candidate)
      if (match)
        return match.id
    }
    throw new Error(`Cloudflare: could not find an active zone matching "${domain}"`)
  }

  return {
    async present(domain: string, txtValue: string): Promise<void> {
      const { baseDomain, fqdn } = challengeFqdn(domain)
      const zoneId = await findZoneId(baseDomain)
      await cfRequest(`/zones/${encodeURIComponent(zoneId)}/dns_records`, {
        method: 'POST',
        body: JSON.stringify({
          type: 'TXT',
          name: fqdn,
          content: txtValue,
          ttl: 120,
        }),
      })
    },

    async cleanup(domain: string, txtValue: string): Promise<void> {
      const { baseDomain, fqdn } = challengeFqdn(domain)
      const zoneId = await findZoneId(baseDomain)
      const list = await cfRequest<Array<{ id: string, content: string }>>(
        `/zones/${encodeURIComponent(zoneId)}/dns_records?type=TXT&name=${encodeURIComponent(fqdn)}`,
      )
      const matching = (list.result ?? []).filter(
        rec => stripTxtQuotes(rec.content) === txtValue,
      )
      for (const rec of matching) {
        await cfRequest(
          `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(rec.id)}`,
          { method: 'DELETE' },
        )
      }
    },

    async test(zones: string[]): Promise<DnsProviderTestResult> {
      const steps: DnsProviderTestStep[] = []
      if (!apiToken) {
        return {
          ok: false,
          steps: [
            {
              name: 'Validate credentials',
              ok: false,
              detail: 'Missing required credential: apiToken',
            },
          ],
        }
      }

      try {
        const verify = await cfRequest<{ id: string, status: string }>('/user/tokens/verify')
        const status = verify.result?.status ?? 'unknown'
        steps.push({
          name: 'Verify Cloudflare API token',
          ok: status === 'active',
          detail: `Token status: ${status}`,
        })
      }
      catch (err) {
        steps.push({
          name: 'Verify Cloudflare API token',
          ok: false,
          detail: err instanceof Error
            ? err.message
            : String(err),
        })
        return { ok: false, steps }
      }

      if (zones.length === 0) {
        try {
          const list = await cfRequest<Array<{ id: string, name: string }>>('/zones?per_page=5')
          const count = list.result?.length ?? 0
          steps.push({
            name: 'List accessible zones',
            ok: true,
            detail: `API token can read ${count} zone(s)`,
          })
        }
        catch (err) {
          steps.push({
            name: 'List accessible zones',
            ok: false,
            detail: err instanceof Error
              ? err.message
              : String(err),
          })
        }
      }
      else {
        for (const rawZone of zones) {
          const zoneName = normalizeDomain(rawZone)
          try {
            const data = await cfRequest<Array<{ id: string, name: string }>>(
              `/zones?name=${encodeURIComponent(zoneName)}`,
            )
            const found = data.result?.find(z => z.name.toLowerCase() === zoneName)
            steps.push({
              name: `Zone access: ${zoneName}`,
              ok: Boolean(found),
              detail: found
                ? `Found zone ${found.name} (${found.id})`
                : `Zone "${zoneName}" not found or inaccessible with this token`,
            })
          }
          catch (err) {
            steps.push({
              name: `Zone access: ${zoneName}`,
              ok: false,
              detail: err instanceof Error
                ? err.message
                : String(err),
            })
          }
        }
      }

      return {
        ok: steps.every(s => s.ok),
        steps,
      }
    },
  }
}

// --- AWS Route53 Provider (SigV4) ---

function createRoute53Provider(credentials: Record<string, string>): DnsProvider {
  const accessKeyId = (
    credentials.accessKeyId
    ?? credentials.access_key_id
    ?? ''
  ).trim()
  const secretAccessKey = (
    credentials.secretAccessKey
    ?? credentials.secret_access_key
    ?? ''
  ).trim()
  const sessionToken = (
    credentials.sessionToken
    ?? credentials.session_token
    ?? ''
  ).trim()
  const configuredZoneId = (
    credentials.hostedZoneId
    ?? credentials.hosted_zone_id
    ?? ''
  )
    .trim()
    .replace(/^\/hostedzone\//, '')
  const endpoint = (
    credentials.endpoint ?? 'https://route53.amazonaws.com'
  ).replace(/\/+$/, '')

  const service = 'route53'
  const region = 'us-east-1'

  async function r53Request(
    method: 'GET' | 'POST',
    pathWithQuery: string,
    body = '',
  ): Promise<string> {
    if (!accessKeyId || !secretAccessKey) {
      throw new Error('Route53 DNS provider requires accessKeyId and secretAccessKey credentials')
    }

    const url = new URL(`${endpoint}${pathWithQuery}`)
    const now = new Date()
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
    const dateStamp = amzDate.slice(0, 8)
    const payloadHash = sha256Hex(body)

    const canonicalQueryParams = Array.from(url.searchParams.entries())
      .map(([k, v]) => [
        rfc3986Encode(k),
        rfc3986Encode(v),
      ] as const)
      .sort(([ak, av], [bk, bv]) => (ak === bk
        ? av.localeCompare(bv)
        : ak.localeCompare(bk)))
      .map(([k, v]) => `${k}=${v}`)
      .join('&')

    const headerMap: Record<string, string> = {
      'host': url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    }
    if (sessionToken) {
      headerMap['x-amz-security-token'] = sessionToken
    }

    const sortedHeaderNames = Object.keys(headerMap).sort()
    const canonicalHeaders = sortedHeaderNames
      .map(name => `${name}:${headerMap[name]!.trim()}\n`)
      .join('')
    const signedHeaders = sortedHeaderNames.join(';')

    const canonicalRequest = [
      method,
      url.pathname,
      canonicalQueryParams,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n')

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n')

    const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp)
    const kRegion = hmacSha256(kDate, region)
    const kService = hmacSha256(kRegion, service)
    const kSigning = hmacSha256(kService, 'aws4_request')
    const signature = hmacSha256(kSigning, stringToSign).toString('hex')

    const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

    const headers: Record<string, string> = {
      'Authorization': authorization,
      'X-Amz-Date': amzDate,
      'X-Amz-Content-Sha256': payloadHash,
    }
    if (sessionToken) {
      headers['X-Amz-Security-Token'] = sessionToken
    }
    if (method === 'POST') {
      headers['Content-Type'] = 'application/xml'
    }

    const res = await fetch(url.toString(), {
      method,
      headers,
      body: method === 'POST'
        ? body
        : undefined,
    })
    const text = await res.text()
    if (!res.ok) {
      const msgMatch = text.match(/<Message>([\s\S]*?)<\/Message>/)
      const detail = msgMatch?.[1]
        ? decodeXmlEntities(msgMatch[1])
        : `HTTP ${res.status} ${res.statusText}`
      throw new Error(`Route53 API error (${method} ${url.pathname}): ${detail}`)
    }
    return text
  }

  async function findHostedZoneId(domain: string): Promise<string> {
    if (configuredZoneId)
      return configuredZoneId
    for (const candidate of candidateZones(domain)) {
      const xml = await r53Request(
        'GET',
        `/2013-04-01/hostedzonesbyname?dnsname=${encodeURIComponent(candidate)}&maxitems=5`,
      )
      const zoneRegex = /<HostedZone>[\s\S]*?<Id>\/hostedzone\/([^<]+)<\/Id>[\s\S]*?<Name>([^<]+)<\/Name>[\s\S]*?<\/HostedZone>/g
      for (const match of xml.matchAll(zoneRegex)) {
        const id = match[1]!
        const name = match[2]!.toLowerCase().replace(/\.$/, '')
        if (name === candidate) {
          return id
        }
      }
    }
    throw new Error(`Route53: could not find hosted zone matching "${domain}"`)
  }

  async function getExistingTxtValues(
    hostedZoneId: string,
    fqdnWithDot: string,
  ): Promise<{ ttl: number, values: string[] }> {
    const xml = await r53Request(
      'GET',
      `/2013-04-01/hostedzone/${encodeURIComponent(hostedZoneId)}/rrset?name=${encodeURIComponent(fqdnWithDot)}&type=TXT&maxitems=1`,
    )
    const rrsetMatch = xml.match(/<ResourceRecordSet>([\s\S]*?)<\/ResourceRecordSet>/)
    if (!rrsetMatch?.[1]) {
      return { ttl: 60, values: [] }
    }
    const block = rrsetMatch[1]
    const nameMatch = block.match(/<Name>([^<]+)<\/Name>/)
    const typeMatch = block.match(/<Type>([^<]+)<\/Type>/)
    if (
      !nameMatch?.[1]
      || nameMatch[1].toLowerCase() !== fqdnWithDot.toLowerCase()
      || typeMatch?.[1] !== 'TXT'
    ) {
      return { ttl: 60, values: [] }
    }
    const ttlMatch = block.match(/<TTL>(\d+)<\/TTL>/)
    const ttl = ttlMatch?.[1]
      ? Number.parseInt(ttlMatch[1], 10)
      : 60
    const values: string[] = []
    const valRegex = /<Value>([\s\S]*?)<\/Value>/g
    for (const valMatch of block.matchAll(valRegex)) {
      values.push(stripTxtQuotes(decodeXmlEntities(valMatch[1]!)))
    }
    return { ttl, values }
  }

  function buildChangeBatchXml(
    action: 'UPSERT' | 'DELETE',
    fqdnWithDot: string,
    ttl: number,
    values: string[],
  ): string {
    const recordsXml = values
      .map(val => `<ResourceRecord><Value>${escapeXml(`"${val}"`)}</Value></ResourceRecord>`)
      .join('')
    return (
      `<?xml version="1.0" encoding="UTF-8"?>`
      + `<ChangeResourceRecordSetsRequest xmlns="https://route53.amazonaws.com/doc/2013-04-01/">`
      + `<ChangeBatch><Changes><Change>`
      + `<Action>${action}</Action>`
      + `<ResourceRecordSet>`
      + `<Name>${escapeXml(fqdnWithDot)}</Name>`
      + `<Type>TXT</Type>`
      + `<TTL>${ttl}</TTL>`
      + `<ResourceRecords>${recordsXml}</ResourceRecords>`
      + `</ResourceRecordSet>`
      + `</Change></Changes></ChangeBatch>`
      + `</ChangeResourceRecordSetsRequest>`
    )
  }

  return {
    async present(domain: string, txtValue: string): Promise<void> {
      const { baseDomain, fqdn } = challengeFqdn(domain)
      const fqdnWithDot = `${fqdn}.`
      const zoneId = await findHostedZoneId(baseDomain)
      const existing = await getExistingTxtValues(zoneId, fqdnWithDot)
      const nextValues = Array.from(new Set([...existing.values, txtValue]))
      const body = buildChangeBatchXml('UPSERT', fqdnWithDot, 60, nextValues)
      await r53Request('POST', `/2013-04-01/hostedzone/${encodeURIComponent(zoneId)}/rrset`, body)
    },

    async cleanup(domain: string, txtValue: string): Promise<void> {
      const { baseDomain, fqdn } = challengeFqdn(domain)
      const fqdnWithDot = `${fqdn}.`
      const zoneId = await findHostedZoneId(baseDomain)
      const existing = await getExistingTxtValues(zoneId, fqdnWithDot)
      if (existing.values.length === 0)
        return

      const remaining = existing.values.filter(v => v !== txtValue)
      if (remaining.length > 0) {
        const body = buildChangeBatchXml('UPSERT', fqdnWithDot, existing.ttl, remaining)
        await r53Request(
          'POST',
          `/2013-04-01/hostedzone/${encodeURIComponent(zoneId)}/rrset`,
          body,
        )
      }
      else {
        const body = buildChangeBatchXml('DELETE', fqdnWithDot, existing.ttl, existing.values)
        await r53Request(
          'POST',
          `/2013-04-01/hostedzone/${encodeURIComponent(zoneId)}/rrset`,
          body,
        )
      }
    },

    async test(zones: string[]): Promise<DnsProviderTestResult> {
      const steps: DnsProviderTestStep[] = []
      if (!accessKeyId || !secretAccessKey) {
        return {
          ok: false,
          steps: [
            {
              name: 'Validate credentials',
              ok: false,
              detail: 'Missing required credentials: accessKeyId and secretAccessKey',
            },
          ],
        }
      }

      try {
        await r53Request('GET', '/2013-04-01/hostedzone?maxitems=1')
        steps.push({
          name: 'Verify AWS SigV4 authentication',
          ok: true,
          detail: 'Authenticated to Route53 API successfully',
        })
      }
      catch (err) {
        steps.push({
          name: 'Verify AWS SigV4 authentication',
          ok: false,
          detail: err instanceof Error
            ? err.message
            : String(err),
        })
        return { ok: false, steps }
      }

      for (const rawZone of zones) {
        const zoneName = normalizeDomain(rawZone)
        try {
          const zoneId = await findHostedZoneId(zoneName)
          steps.push({
            name: `Hosted zone lookup: ${zoneName}`,
            ok: true,
            detail: `Resolved hosted zone ID ${zoneId}`,
          })
        }
        catch (err) {
          steps.push({
            name: `Hosted zone lookup: ${zoneName}`,
            ok: false,
            detail: err instanceof Error
              ? err.message
              : String(err),
          })
        }
      }

      return {
        ok: steps.every(s => s.ok),
        steps,
      }
    },
  }
}

// --- Aliyun DNS (AliDNS) Provider (RPC HMAC-SHA1) ---

interface AliDnsDomainsResponse {
  Domains?: {
    Domain?: Array<{ DomainName: string }>
  }
  Code?: string
  Message?: string
}

function createAliDnsProvider(credentials: Record<string, string>): DnsProvider {
  const accessKeyId = (
    credentials.accessKeyId
    ?? credentials.access_key_id
    ?? ''
  ).trim()
  const accessKeySecret = (
    credentials.accessKeySecret
    ?? credentials.access_key_secret
    ?? ''
  ).trim()
  const endpoint = (
    credentials.endpoint ?? 'https://alidns.aliyuncs.com'
  ).replace(/\/+$/, '')

  async function aliRequest<T extends { Code?: string, Message?: string }>(
    action: string,
    actionParams: Record<string, string> = {},
  ): Promise<T> {
    if (!accessKeyId || !accessKeySecret) {
      throw new Error('AliDNS provider requires accessKeyId and accessKeySecret credentials')
    }

    const params: Record<string, string> = {
      Format: 'JSON',
      Version: '2015-01-09',
      AccessKeyId: accessKeyId,
      SignatureMethod: 'HMAC-SHA1',
      Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      SignatureVersion: '1.0',
      SignatureNonce: randomUUID(),
      Action: action,
      ...actionParams,
    }

    const sortedKeys = Object.keys(params).sort()
    const canonicalQuery = sortedKeys
      .map(k => `${rfc3986Encode(k)}=${rfc3986Encode(params[k]!)}`)
      .join('&')

    const stringToSign = `POST&%2F&${rfc3986Encode(canonicalQuery)}`
    const signature = createHmac('sha1', `${accessKeySecret}&`)
      .update(stringToSign)
      .digest('base64')

    const formBody = `${canonicalQuery}&Signature=${rfc3986Encode(signature)}`

    const res = await fetch(`${endpoint}/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody,
    })

    const data = (await res.json().catch(() => null)) as T | null
    if (!res.ok || data?.Code) {
      const detail = data?.Code
        ? `${data.Code}: ${data.Message ?? 'unknown error'}`
        : `HTTP ${res.status} ${res.statusText}`
      throw new Error(`AliDNS API error (${action}): ${detail}`)
    }
    return (data ?? {}) as T
  }

  async function resolveDomainAndRr(domain: string): Promise<{ domainName: string, rr: string }> {
    const { baseDomain, fqdn } = challengeFqdn(domain)
    const candidates = candidateZones(baseDomain)
    for (const candidate of candidates) {
      const resp = await aliRequest<AliDnsDomainsResponse>('DescribeDomains', {
        KeyWord: candidate,
        PageSize: '50',
      })
      const match = resp.Domains?.Domain?.find(
        d => d.DomainName.toLowerCase() === candidate,
      )
      if (match) {
        const domainName = match.DomainName.toLowerCase()
        const suffix = `.${domainName}`
        const rr = fqdn.endsWith(suffix)
          ? fqdn.slice(0, -suffix.length)
          : '_acme-challenge'
        return { domainName, rr }
      }
    }
    throw new Error(`AliDNS: could not find registered domain matching "${domain}"`)
  }

  return {
    async present(domain: string, txtValue: string): Promise<void> {
      const { domainName, rr } = await resolveDomainAndRr(domain)
      await aliRequest('AddDomainRecord', {
        DomainName: domainName,
        RR: rr,
        Type: 'TXT',
        Value: txtValue,
        TTL: '600',
      })
    },

    async cleanup(domain: string, _txtValue: string): Promise<void> {
      const { domainName, rr } = await resolveDomainAndRr(domain)
      await aliRequest('DeleteSubDomainRecords', {
        DomainName: domainName,
        RR: rr,
        Type: 'TXT',
      })
    },

    async test(zones: string[]): Promise<DnsProviderTestResult> {
      const steps: DnsProviderTestStep[] = []
      if (!accessKeyId || !accessKeySecret) {
        return {
          ok: false,
          steps: [
            {
              name: 'Validate credentials',
              ok: false,
              detail: 'Missing required credentials: accessKeyId and accessKeySecret',
            },
          ],
        }
      }

      let domains: string[] = []
      try {
        const resp = await aliRequest<AliDnsDomainsResponse>('DescribeDomains', {
          PageSize: '100',
        })
        domains = (resp.Domains?.Domain ?? []).map(d => d.DomainName.toLowerCase())
        steps.push({
          name: 'Verify AliDNS credentials (DescribeDomains)',
          ok: true,
          detail: `Authenticated successfully (${domains.length} domain(s) listed)`,
        })
      }
      catch (err) {
        steps.push({
          name: 'Verify AliDNS credentials (DescribeDomains)',
          ok: false,
          detail: err instanceof Error
            ? err.message
            : String(err),
        })
        return { ok: false, steps }
      }

      for (const rawZone of zones) {
        const zoneName = normalizeDomain(rawZone)
        const found = domains.includes(zoneName)
        steps.push({
          name: `Domain access: ${zoneName}`,
          ok: found,
          detail: found
            ? `Domain "${zoneName}" is managed in this AliDNS account`
            : `Domain "${zoneName}" was not returned by DescribeDomains`,
        })
      }

      return {
        ok: steps.every(s => s.ok),
        steps,
      }
    },
  }
}

// --- Webhook Provider ---

function createWebhookProvider(credentials: Record<string, string>): DnsProvider {
  const url = (credentials.url ?? credentials.webhookUrl ?? '').trim()
  const secret = (credentials.secret ?? credentials.token ?? '').trim()

  async function postWebhook(payload: {
    action: 'present' | 'cleanup' | 'test'
    fqdn: string
    domain: string
    value: string
  }): Promise<{ status: number, body: string }> {
    if (!url) {
      throw new Error('Webhook DNS provider requires a url credential')
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }
    if (secret) {
      headers.Authorization = `Bearer ${secret}`
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    })
    const text = await res.text()
    if (!res.ok) {
      throw new Error(
        `Webhook DNS error (${payload.action} ${payload.fqdn}): HTTP ${res.status} ${text || res.statusText}`,
      )
    }
    return { status: res.status, body: text }
  }

  return {
    async present(domain: string, txtValue: string): Promise<void> {
      const { baseDomain, fqdn } = challengeFqdn(domain)
      await postWebhook({
        action: 'present',
        fqdn,
        domain: baseDomain,
        value: txtValue,
      })
    },

    async cleanup(domain: string, txtValue: string): Promise<void> {
      const { baseDomain, fqdn } = challengeFqdn(domain)
      await postWebhook({
        action: 'cleanup',
        fqdn,
        domain: baseDomain,
        value: txtValue,
      })
    },

    async test(zones: string[]): Promise<DnsProviderTestResult> {
      const steps: DnsProviderTestStep[] = []
      if (!url) {
        return {
          ok: false,
          steps: [
            {
              name: 'Validate webhook URL',
              ok: false,
              detail: 'Missing required credential: url',
            },
          ],
        }
      }

      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error(`Unsupported protocol "${parsed.protocol}"`)
        }
        steps.push({
          name: 'Validate webhook URL',
          ok: true,
          detail: `Target endpoint: ${parsed.origin}${parsed.pathname}`,
        })
      }
      catch (err) {
        return {
          ok: false,
          steps: [
            {
              name: 'Validate webhook URL',
              ok: false,
              detail: err instanceof Error
                ? err.message
                : String(err),
            },
          ],
        }
      }

      const sampleDomain = zones[0]
        ? normalizeDomain(zones[0])
        : 'example.com'
      try {
        const resp = await postWebhook({
          action: 'test',
          fqdn: `_acme-challenge.${sampleDomain}`,
          domain: sampleDomain,
          value: 'graft-dns-verify',
        })
        steps.push({
          name: 'Send test webhook POST',
          ok: true,
          detail: `Webhook responded with HTTP ${resp.status}`,
        })
      }
      catch (err) {
        steps.push({
          name: 'Send test webhook POST',
          ok: false,
          detail: err instanceof Error
            ? err.message
            : String(err),
        })
      }

      return {
        ok: steps.every(s => s.ok),
        steps,
      }
    },
  }
}

// --- Manual Provider ---

function createManualProvider(): DnsProvider {
  return {
    async present(domain: string, txtValue: string): Promise<void> {
      const { fqdn } = challengeFqdn(domain)
      throw new ManualDnsRequiredError(fqdn, txtValue)
    },

    async cleanup(_domain: string, _txtValue: string): Promise<void> {
      // Manual cleanup is performed by the operator.
    },

    async test(zones: string[]): Promise<DnsProviderTestResult> {
      const steps: DnsProviderTestStep[] = [
        {
          name: 'Validate manual DNS configuration',
          ok: true,
          detail:
            zones.length > 0
              ? `Configured for manual TXT verification on zone(s): ${zones.map(normalizeDomain).join(', ')}`
              : 'Manual DNS provider is ready; TXT records will be reported via MANUAL_DNS_REQUIRED errors',
        },
      ]
      return { ok: true, steps }
    },
  }
}

export function createDnsProvider(
  type: DnsProviderType,
  credentials: Record<string, string>,
): DnsProvider {
  switch (type) {
    case 'cloudflare':
      return createCloudflareProvider(credentials)
    case 'route53':
      return createRoute53Provider(credentials)
    case 'alidns':
      return createAliDnsProvider(credentials)
    case 'webhook':
      return createWebhookProvider(credentials)
    case 'manual':
      return createManualProvider()
  }
}
