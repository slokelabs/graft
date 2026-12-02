import type { DnsProvider } from '@graft/contract'

export type SanProblem = 'invalid' | 'wildcard' | 'ipNeedsLocal' | 'singleLabelNeedsLocal'

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export function splitSans(input: string): string[] {
  return input
    .split(/[\s,;，；、]+/)
    .map(normalizeSan)
    .filter(Boolean)
}

export function normalizeSan(raw: string): string {
  let value = raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '')
  // Internationalized names are submitted in their punycode form.
  if ([...value].some(ch => (ch.codePointAt(0) ?? 0) > 0x7F)) {
    const wildcard = value.startsWith('*.')
    try {
      const host = new URL(`http://${wildcard
        ? value.slice(2)
        : value}`).hostname
      value = wildcard
        ? `*.${host}`
        : host
    }
    catch {
      return value
    }
  }
  return value
}

export function isIpAddress(value: string): boolean {
  const ipv4 = value.split('.')
  if (ipv4.length === 4 && ipv4.every(p => /^\d{1,3}$/.test(p) && Number(p) <= 255))
    return true
  if (!value.includes(':') || !/^[0-9a-f:.]+$/.test(value))
    return false
  try {
    return new URL(`http://[${value}]`).hostname.length > 2
  }
  catch {
    return false
  }
}

export function validateSan(value: string, local: boolean): SanProblem | null {
  if (isIpAddress(value))
    return local ? null : 'ipNeedsLocal'
  const wildcard = value.startsWith('*.')
  const name = wildcard
    ? value.slice(2)
    : value
  if (name.includes('*'))
    return 'wildcard'
  if (!name || value.length > 253)
    return 'invalid'
  const labels = name.split('.')
  if (!labels.every(label => LABEL.test(label)))
    return 'invalid'
  // An all-numeric final label is a malformed address, never a domain.
  if (/^\d+$/.test(labels[labels.length - 1] ?? ''))
    return 'invalid'
  if (labels.length < 2 && !local)
    return 'singleLabelNeedsLocal'
  return null
}

export function zoneContains(zone: string, san: string): boolean {
  const normZone = zone.trim().toLowerCase().replace(/\.$/, '')
  const name = san.replace(/^\*\./, '')
  return name === normZone || name.endsWith(`.${normZone}`)
}

/** Picks the provider covering the most names, preferring the most specific zone. */
export function matchDnsProvider(providers: DnsProvider[], sans: string[]): DnsProvider | null {
  let best: { provider: DnsProvider, covered: number, depth: number } | null = null
  for (const provider of providers) {
    let covered = 0
    let depth = 0
    for (const san of sans) {
      const zones = provider.zones.filter(zone => zoneContains(zone, san))
      if (zones.length === 0)
        continue
      covered += 1
      depth += Math.max(...zones.map(zone => zone.length))
    }
    if (covered === 0)
      continue
    if (!best || covered > best.covered || (covered === best.covered && depth > best.depth)) {
      best = { provider, covered, depth }
    }
  }
  return best?.provider ?? null
}

/** Approximate apex used to group names; handles common two-level public suffixes. */
export function apexOf(san: string): string {
  if (isIpAddress(san))
    return san
  const labels = san.replace(/^\*\./, '').split('.')
  const secondLevel = /^(?:com|net|org|gov|edu|co|ac)$/
  const take
    = labels.length > 2
      && (labels[labels.length - 1]?.length ?? 0) === 2
      && secondLevel.test(labels[labels.length - 2] ?? '')
      ? 3
      : 2
  return labels.slice(-take).join('.')
}
