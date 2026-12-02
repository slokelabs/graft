// Deterministic UTC formatting keeps server and client output identical.

const pad = (value: number) => String(value).padStart(2, '0')

export function formatDate(ms: number): string {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

export function formatTime(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

export function formatDateTime(ms: number): string {
  return `${formatDate(ms)} ${formatTime(ms)}:${pad(new Date(ms).getUTCSeconds())}`
}

export function formatUtc(ms: number): string {
  return `${formatDateTime(ms)} UTC`
}

export type DurationUnit = 'seconds' | 'minutes' | 'hours' | 'days'

/** Compact duration: hours are used below 48h so short lifetimes stay precise. */
export function splitDuration(ms: number): { unit: DurationUnit, value: number } {
  const seconds = Math.max(0, Math.floor(Math.abs(ms) / 1000))
  if (seconds < 60)
    return { unit: 'seconds', value: seconds }
  if (seconds < 3600) {
    return {
      unit: 'minutes',
      value: Math.floor(seconds / 60),
    }
  }
  if (seconds < 48 * 3600) {
    return {
      unit: 'hours',
      value: Math.floor(seconds / 3600),
    }
  }
  return {
    unit: 'days',
    value: Math.floor(seconds / 86400),
  }
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(total / 60)}:${pad(total % 60)}`
}

/** `9C:4E:11:…` for hex digests; other values are returned unchanged. */
export function formatFingerprint(value: string): string {
  const compact = value.replace(/^sha256:/i, '').replace(/:/g, '')
  if (compact.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(compact))
    return value
  return (compact.toUpperCase().match(/.{2}/g) ?? []).join(':')
}

export function truncateMiddle(value: string, head = 8, tail = 5): string {
  if (value.length <= head + tail + 1)
    return value
  return `${value.slice(0, head)}…${value.slice(-tail)}`
}
