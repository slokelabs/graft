export const AUDIT_PAGE_SIZE = 50

export const auditFilterKeys = ['actor', 'event', 'target', 'result'] as const

export const auditRanges = {
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
} as const

export type AuditRange = keyof typeof auditRanges

export type AuditFilters = Record<(typeof auditFilterKeys)[number], string> & {
  range: AuditRange | ''
}

export function parseAuditFilters(params: Record<string, string | string[] | undefined>) {
  const read = (key: string) => {
    const value = params[key]
    return (Array.isArray(value)
      ? value[0]
      : value)?.trim() ?? ''
  }
  const result = read('result')
  const range = read('range')
  return {
    actor: read('actor'),
    event: read('event'),
    target: read('target'),
    result: result === 'ok' || result === 'error'
      ? result
      : '',
    range: range in auditRanges
      ? (range as AuditRange)
      : '',
  } satisfies AuditFilters
}

/** Query understood by the audit API; the time range is applied in the browser. */
export function auditQuery(filters: AuditFilters, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams()
  for (const key of auditFilterKeys) {
    if (filters[key])
      query.set(key, filters[key])
  }
  for (const [key, value] of Object.entries(extra)) query.set(key, value)
  const text = query.toString()
  return text
    ? `?${text}`
    : ''
}
