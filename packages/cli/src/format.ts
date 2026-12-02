export function shortFingerprint(fp: string | null | undefined): string {
  if (!fp)
    return '-'
  const cleaned = fp.replace(/^sha256:/i, '')
  return cleaned.length > 16
    ? `${cleaned.slice(0, 16)}…`
    : cleaned
}

export function formatTimestamp(ts: number | null | undefined): string {
  if (!ts)
    return '-'
  return new Date(ts).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function formatTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => {
    let max = h.length
    for (const row of rows) {
      const cell = row[i] ?? ''
      if (cell.length > max)
        max = cell.length
    }
    return max
  })

  const padRow = (cols: string[]) =>
    cols.map((col, i) => col.padEnd(widths[i] ?? 0)).join('  ').trimEnd()

  const lines = [
    padRow(headers),
    widths.map(w => '-'.repeat(w)).join('  '),
    ...rows.map(padRow),
  ]
  return lines.join('\n')
}
