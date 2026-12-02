/** Semantic tones shared by status pills, icon boxes and metric cards. */
export type Tone = 'ok' | 'warn' | 'bad' | 'badSolid' | 'pending' | 'neutral' | 'plain'

/** Tinted surface: background, hairline border and foreground. */
export const toneSurface: Record<Tone, string> = {
  ok: 'border-ok/25 bg-ok/10 text-ok',
  warn: 'border-warn/25 bg-warn/10 text-warn',
  bad: 'border-bad/25 bg-bad/10 text-bad',
  badSolid: 'border-bad bg-bad text-on-bad',
  pending: 'border-link/25 bg-link/10 text-link',
  neutral: 'border-border bg-muted text-muted-foreground',
  plain: 'border-border bg-card text-foreground',
}

/** Text color alone, for numbers and inline icons. */
export const toneText: Record<Tone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  bad: 'text-bad',
  badSolid: 'text-bad',
  pending: 'text-link',
  neutral: 'text-muted-foreground',
  plain: 'text-foreground',
}

/** Solid fill, for meters and legend markers. */
export const toneFill: Record<Tone, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  bad: 'bg-bad',
  badSolid: 'bg-bad',
  pending: 'bg-link',
  neutral: 'bg-border-strong',
  plain: 'bg-foreground',
}
