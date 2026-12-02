const DURATION_TOKEN_RE = /(\d+)(ms|[smhd])/g

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
}

/**
 * Parses a duration string such as "30s", "5m", "1h", "1m30s", "2d" into milliseconds.
 * Throws an Error if the string is invalid or resolves to <= 0ms.
 */
export function parseDurationMs(input: string): number {
  const trimmed = input.trim()
  if (!trimmed) {
    throw new Error('Duration cannot be empty')
  }

  let totalMs = 0
  let matchedLen = 0

  for (const match of trimmed.matchAll(DURATION_TOKEN_RE)) {
    const full = match[0]
    const valueStr = match[1]
    const unit = match[2]
    if (match.index !== matchedLen || !valueStr || !unit) {
      throw new Error(`Invalid duration format: "${input}" (expected e.g. 30s, 5m, 1h)`)
    }
    const factor = UNIT_MS[unit]
    if (!factor) {
      throw new Error(`Unsupported duration unit "${unit}" in "${input}"`)
    }
    totalMs += Number.parseInt(valueStr, 10) * factor
    matchedLen += full.length
  }

  if (matchedLen !== trimmed.length || totalMs <= 0) {
    throw new Error(`Invalid duration format: "${input}" (expected positive duration like 30s, 5m, 1h)`)
  }

  return totalMs
}

export function isValidDuration(input: string): boolean {
  try {
    return parseDurationMs(input) > 0
  }
  catch {
    return false
  }
}

/**
 * Parses either a duration string (e.g. "5m") or a plain positive integer of seconds (e.g. "300").
 */
export function parseIntervalSeconds(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) {
      throw new Error(`Invalid interval seconds: ${input}`)
    }
    return Math.round(input)
  }
  const trimmed = input.trim()
  if (/^\d+$/.test(trimmed)) {
    const sec = Number.parseInt(trimmed, 10)
    if (sec <= 0) {
      throw new Error(`Interval must be positive: "${input}"`)
    }
    return sec
  }
  const ms = parseDurationMs(trimmed)
  return Math.max(1, Math.round(ms / 1000))
}

/**
 * Formats seconds into a concise duration string (e.g. 300 -> "5m", 3600 -> "1h", 90 -> "90s").
 */
export function formatDurationSeconds(seconds: number): string {
  const s = Math.max(1, Math.round(seconds))
  if (s % 86400 === 0)
    return `${s / 86400}d`
  if (s % 3600 === 0)
    return `${s / 3600}h`
  if (s % 60 === 0)
    return `${s / 60}m`
  return `${s}s`
}

/**
 * Converts a duration into a standard 5-field cron schedule expression.
 */
export function durationToCronExpression(input: string): string {
  const totalSeconds = parseIntervalSeconds(input)
  const minutes = Math.max(1, Math.round(totalSeconds / 60))

  if (minutes < 60) {
    if (minutes === 1)
      return '* * * * *'
    return `*/${minutes} * * * *`
  }

  const hours = Math.round(minutes / 60)
  if (hours < 24) {
    if (hours === 1)
      return '0 * * * *'
    return `0 */${hours} * * *`
  }

  const days = Math.max(1, Math.round(hours / 24))
  if (days === 1)
    return '0 0 * * *'
  return `0 0 */${days} * *`
}
