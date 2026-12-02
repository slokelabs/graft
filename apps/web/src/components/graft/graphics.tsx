/*
 * Brand mark, icon badges, line-art illustrations and stat cards.
 */
import type { ChallengeType, IssuerEnvironment } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import type { Tone } from './tones'
import {
  Activity,
  ArrowDownToLine,
  BadgeCheck,
  Bell,
  CircleCheck,
  CircleDot,
  CircleMinus,
  CircleX,
  FlaskConical,
  Globe,
  HardDrive,
  KeyRound,
  Landmark,
  LogIn,
  Monitor,
  Network,
  RefreshCw,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Terminal,
  Waypoints,
} from 'lucide-react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { Badge } from '@/components/ui/misc'
import { cn } from '@/lib/utils'
import { toneFill, toneSurface, toneText } from './tones'

export type { Tone } from './tones'
export { toneFill, toneSurface, toneText } from './tones'

// --- Brand ---

type GraftMarkProps = Omit<ComponentProps<'svg'>, 'children'> & {
  /** Accessible name; the mark is decorative without it. */
  title?: string
}

/**
 * A certificate shield holding a graft: a new scion (emerald node) spliced onto a rootstock.
 * Size it with a class such as `size-7`; it stays crisp from 20px to 40px.
 */
export function GraftMark({ className, title, ...props }: GraftMarkProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      className={cn('size-7 shrink-0', className)}
      {...(title
        ? { 'role': 'img', 'aria-label': title }
        : { 'aria-hidden': true })}
      {...props}
    >
      <path
        d="M16 1.5 28.5 5.9v9.8c0 7.2-5 12.5-12.5 14.8C8.5 28.2 3.5 22.9 3.5 15.7V5.9Z"
        className="fill-brand-tile"
      />
      <g className="stroke-brand-ink" strokeWidth="2.25" strokeLinecap="round">
        <path d="M12.25 23.25V12.5" />
        <path d="m12.25 19.75 6.5-6.5" />
        <circle cx="12.25" cy="10" r="2.4" />
      </g>
      <circle cx="20.75" cy="11.25" r="3.25" className="fill-brand-accent" />
    </svg>
  )
}

type GraftBrandProps = {
  size?: 'sm' | 'md' | 'lg'
  /** Second line under the wordmark, e.g. the instance host. */
  subtitle?: ReactNode
  /** Micro label next to the wordmark. Pass `null` to hide it. */
  badge?: ReactNode
  className?: string
  /** Applied to the text column, e.g. `max-lg:sr-only` in a collapsed rail. */
  textClassName?: string
}

const brandSizes = {
  sm: { mark: 'size-6', word: 'text-sm', gap: 'gap-2' },
  md: { mark: 'size-7', word: 'text-base', gap: 'gap-2.5' },
  lg: { mark: 'size-10', word: 'text-lg', gap: 'gap-3' },
} as const

/** Mark, `GRAFT` wordmark, `PKI` tag and optional subtitle. */
export function GraftBrand({ size = 'md', subtitle, badge, className, textClassName }: GraftBrandProps) {
  const t = useTranslations('app')
  const scale = brandSizes[size]
  const tag = badge === undefined
    ? t('badge')
    : badge
  return (
    <span className={cn('inline-flex min-w-0 items-center', scale.gap, className)}>
      <GraftMark className={scale.mark} />
      <span className={cn('flex min-w-0 flex-col justify-center', textClassName)}>
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span className={cn('font-mono leading-none font-semibold tracking-[0.12em] text-foreground uppercase', scale.word)}>
            {t('name')}
          </span>
          {tag
            ? (
                <span className="label-micro inline-flex h-4.5 items-center rounded-sm border border-border-strong pr-1 pl-[5px] text-faint">
                  {tag}
                </span>
              )
            : null}
        </span>
        {subtitle
          ? <span className="mt-1 truncate font-data text-faint">{subtitle}</span>
          : null}
      </span>
    </span>
  )
}

// --- Icon boxes ---

type IconBoxProps = {
  icon: LucideIcon
  tone?: Tone
  size?: 'sm' | 'md' | 'lg'
  shape?: 'square' | 'circle'
  spin?: boolean
  /** Accessible name; the box is decorative without it. */
  label?: string
  className?: string
}

const boxSizes = {
  sm: 'size-6 [&_svg]:size-3.5',
  md: 'size-8 [&_svg]:size-4',
  lg: 'size-10 [&_svg]:size-5',
} as const

/** Tinted rounded square (or circle) around a single icon. */
export function IconBox({
  icon: Icon,
  tone = 'neutral',
  size = 'md',
  shape = 'square',
  spin,
  label,
  className,
}: IconBoxProps) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center border',
        shape === 'circle'
          ? 'rounded-full'
          : size === 'lg'
            ? 'rounded-lg'
            : 'rounded-md',
        boxSizes[size],
        toneSurface[tone],
        className,
      )}
      title={label}
      {...(label
        ? { 'role': 'img', 'aria-label': label }
        : { 'aria-hidden': true })}
    >
      <Icon className={cn(spin && 'animate-spin')} aria-hidden />
    </span>
  )
}

// --- Domain badges ---

const challengeIcons: Record<ChallengeType, LucideIcon> = {
  'dns-01': Globe,
  'http-01': Network,
  'local': Shield,
}

/** `dns-01`, `http-01` or `local` as an icon-backed pill. */
export function ChallengeBadge({ type, className }: { type: ChallengeType, className?: string }) {
  const t = useTranslations('challenge')
  const Icon = challengeIcons[type]
  return (
    <Badge className={cn('h-6 gap-1.5 bg-card px-2 text-foreground [&_svg]:size-3.5 [&_svg]:text-faint', className)}>
      <Icon aria-hidden />
      {t(type)}
    </Badge>
  )
}

const environmentStyles: Record<IssuerEnvironment, { icon: LucideIcon, className: string }> = {
  production: { icon: BadgeCheck, className: '[&_svg]:text-ok' },
  staging: { icon: FlaskConical, className: 'border-dashed border-warn/50 [&_svg]:text-warn' },
  local: { icon: HardDrive, className: '[&_svg]:text-faint' },
}

type IssuerBadgeProps = {
  environment: IssuerEnvironment
  /** Replaces the environment name, e.g. with the issuer name. */
  label?: ReactNode
  className?: string
}

/** Issuer environment tag: production, staging or local. */
export function IssuerBadge({ environment, label, className }: IssuerBadgeProps) {
  const t = useTranslations('environment')
  const { icon: Icon, className: styles } = environmentStyles[environment]
  return (
    <Badge
      className={cn('h-6 gap-1.5 bg-card px-2 text-foreground [&_svg]:size-3.5', styles, className)}
      title={label
        ? t(environment)
        : undefined}
    >
      <Icon aria-hidden />
      {label ?? t(environment)}
    </Badge>
  )
}

// --- Platforms ---

type GlyphProps = { className?: string }

function LinuxGlyph({ className }: GlyphProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M5.4 6.2V4.4a2.6 2.6 0 0 1 5.2 0v1.8c0 1.3 2 3 2 5.3 0 .9-.4 1.5-.9 1.8M4.3 13.3c-.5-.3-.9-.9-.9-1.8 0-2.3 2-4 2-5.3" />
      <path d="M2.8 14.2h3.4M9.8 14.2h3.4M6.2 13.6h3.6" />
      <path d="M6.7 6.4 8 7.3l1.3-.9" />
      <path d="M6.9 4.6h.01M9.1 4.6h.01" strokeWidth="1.6" />
    </svg>
  )
}

function AppleGlyph({ className }: GlyphProps) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M11.2 8.5c0-1.4 1.1-2 1.2-2.1-.7-1-1.7-1.1-2-1.1-.9-.1-1.7.5-2.1.5s-1.1-.5-1.8-.5c-.9 0-1.8.5-2.3 1.4-1 1.7-.3 4.2.7 5.6.5.7 1 1.4 1.8 1.4.7 0 1-.5 1.8-.5s1.1.5 1.8.4c.8 0 1.3-.7 1.7-1.4.5-.8.8-1.5.8-1.6 0 0-1.6-.6-1.6-2.1ZM9.9 4.4c.4-.5.7-1.1.6-1.8-.6 0-1.3.4-1.7.9-.4.4-.7 1.1-.6 1.7.6.1 1.3-.3 1.7-.8Z" />
    </svg>
  )
}

function DockerGlyph({ className }: GlyphProps) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M3 5.6h2v1.8H3zM5.5 5.6h2v1.8h-2zM8 5.6h2v1.8H8zM5.5 3.3h2v1.8h-2zM8 3.3h2v1.8H8z" />
      <path d="M1 8.1h10.9c.2-.8.7-1.4 1.2-1.7.3.4.6 1 .5 1.7.5-.1 1.1 0 1.4.2-.3.8-1.1 1.3-2.1 1.3-1 2.6-3.2 3.9-6 3.9C3.5 13.5 1.3 11.6 1 8.1Z" />
    </svg>
  )
}

function WindowsGlyph({ className }: GlyphProps) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M2.5 2.5h5v5h-5zM8.5 2.5h5v5h-5zM2.5 8.5h5v5h-5zM8.5 8.5h5v5h-5z" />
    </svg>
  )
}

type PlatformKind = 'linux' | 'darwin' | 'docker' | 'windows' | 'generic'

const platforms: Record<Exclude<PlatformKind, 'generic'>, { name: string, glyph: (props: GlyphProps) => ReactNode }> = {
  linux: { name: 'Linux', glyph: LinuxGlyph },
  darwin: { name: 'macOS', glyph: AppleGlyph },
  docker: { name: 'Docker', glyph: DockerGlyph },
  windows: { name: 'Windows', glyph: WindowsGlyph },
}

function platformKind(platform: string): PlatformKind {
  const value = platform.toLowerCase()
  if (value.includes('docker') || value.includes('container'))
    return 'docker'
  if (value.startsWith('darwin') || value.startsWith('mac'))
    return 'darwin'
  if (value.startsWith('win'))
    return 'windows'
  if (value.startsWith('linux'))
    return 'linux'
  return 'generic'
}

type PlatformBadgeProps = {
  platform: string | null | undefined
  arch?: string | null
  className?: string
}

/** OS and architecture, as reported by the host CLI (`process.platform`, `process.arch`). */
export function PlatformBadge({ platform, arch, className }: PlatformBadgeProps) {
  const t = useTranslations('platform')
  const kind = platform
    ? platformKind(platform)
    : 'generic'
  const known = kind === 'generic'
    ? null
    : platforms[kind]
  const Glyph = known?.glyph ?? Monitor
  return (
    <Badge className={cn('h-6 gap-1.5 bg-card px-2 text-foreground [&_svg]:size-3.5 [&_svg]:text-muted-foreground', !platform && 'text-faint', className)}>
      <Glyph className="size-3.5" />
      {known?.name ?? platform ?? t('unknown')}
      {arch
        ? <span className="border-l border-border pl-1.5 font-mono font-normal text-faint">{arch}</span>
        : null}
    </Badge>
  )
}

// --- Events ---

type EventVisual = { icon: LucideIcon, tone: Tone }

/** Host pull events have no prefix; each gets its own icon. */
const pullEvents: Record<string, EventVisual> = {
  enroll: { icon: Server, tone: 'ok' },
  pull: { icon: ArrowDownToLine, tone: 'pending' },
  not_modified: { icon: CircleMinus, tone: 'neutral' },
  deploy_ok: { icon: CircleCheck, tone: 'ok' },
  deploy_error: { icon: CircleX, tone: 'bad' },
  hook_ok: { icon: Terminal, tone: 'ok' },
  hook_error: { icon: Terminal, tone: 'bad' },
  heartbeat: { icon: Activity, tone: 'neutral' },
}

/** Audit and notification events, keyed by the part before the first dot. */
const eventPrefixes: Record<string, LucideIcon> = {
  cert: ShieldCheck,
  certificate: ShieldCheck,
  host: Server,
  token: KeyRound,
  issuer: Landmark,
  dns: Globe,
  provider: Waypoints,
  auth: LogIn,
  user: LogIn,
  settings: Settings,
  renewal: RefreshCw,
  notification: Bell,
}

function eventTone(event: string): Tone {
  if (/fail|error/.test(event))
    return 'bad'
  if (/(?:deleted|revoked)$/.test(event))
    return 'warn'
  if (/(?:created|issued|renewed|enrolled|setup)$/.test(event))
    return 'ok'
  if (/(?:pulled|renew|run)$/.test(event))
    return 'pending'
  return 'neutral'
}

/** Icon and tone for an audit event (`cert.renewed`) or host pull event (`deploy_ok`). */
export function eventVisual(event: string, result?: 'ok' | 'error'): EventVisual {
  const visual = pullEvents[event] ?? {
    icon: eventPrefixes[event.split('.')[0] ?? ''] ?? CircleDot,
    tone: eventTone(event),
  }
  return result === 'error'
    ? { ...visual, tone: 'bad' }
    : visual
}

type EventIconProps = {
  event: string
  /** Forces the red tone when the recorded result is an error. */
  result?: 'ok' | 'error'
  size?: 'sm' | 'md' | 'lg'
  shape?: 'square' | 'circle'
  label?: string
  className?: string
}

export function EventIcon({ event, result, size = 'sm', shape, label, className }: EventIconProps) {
  const { icon, tone } = eventVisual(event, result)
  return (
    <IconBox
      icon={icon}
      tone={tone}
      size={size}
      shape={shape}
      label={label}
      className={className}
    />
  )
}

// --- Empty states ---

export type EmptyStateKind = 'certificates' | 'hosts' | 'providers' | 'audit' | 'allClear'

/* Line art uses three weights: structure, focal strokes and quiet guides. */
const frame = 'fill-card stroke-border-strong'
const ink = 'fill-none stroke-muted-foreground'
const guide = 'fill-none stroke-border-strong'

const art: Record<EmptyStateKind, ReactNode> = {
  certificates: (
    <>
      <rect x="52" y="14" width="68" height="76" rx="6" className={frame} />
      <rect x="40" y="24" width="68" height="76" rx="6" className={frame} />
      <path d="M52 40h32" className={ink} />
      <path d="M52 50h44M52 58h44M52 66h24" className={guide} />
      <circle cx="108" cy="80" r="15" className={frame} />
      <path d="m101.5 80 4.5 4.5 8.5-9" className={ink} />
      <path d="m100 93-3 13 7-3.5 4 5.5 1-13" className={ink} />
    </>
  ),
  hosts: (
    <>
      {[22, 48, 74].map(y => (
        <g key={y}>
          <rect x="22" y={y} width="76" height="20" rx="4" className={frame} />
          <circle cx="33" cy={y + 10} r="2" className={ink} />
          <circle cx="42" cy={y + 10} r="2" className={guide} />
          <path d={`M66 ${y + 10}h22`} className={guide} />
        </g>
      ))}
      <path d="M98 32h14a6 6 0 0 1 6 6v14a6 6 0 0 0 6 6h4M98 84h14a6 6 0 0 0 6-6V64a6 6 0 0 1 6-6M98 58h30" className={guide} strokeDasharray="3 3" />
      <rect x="128" y="48" width="20" height="20" rx="5" className={frame} />
      <path d="M138 53v10M133 58h10" className={ink} />
    </>
  ),
  providers: (
    <>
      <path d="M64 56H44M96 48l22-18M96 66l22 18" className={guide} strokeDasharray="3 3" />
      <path d="m80 36 17.5 10v20L80 76 62.5 66V46Z" className={frame} />
      <circle cx="73" cy="62" r="2.5" className={ink} />
      <circle cx="73" cy="50" r="2.5" className={ink} />
      <circle cx="87" cy="50" r="2.5" className={ink} />
      <path d="M73 59.5v-7M73 59c0-6 14-1 14-6.5" className={ink} />
      <circle cx="28" cy="56" r="16" className={frame} />
      <path d="M12 56h32M28 40c-10 9-10 23 0 32 10-9 10-23 0-32" className={guide} />
      <rect x="118" y="14" width="30" height="30" rx="6" className={frame} />
      <path d="M126 24h14M126 29h14M126 34h8" className={guide} />
      <rect x="118" y="70" width="30" height="30" rx="6" className={frame} />
      <path d="m127 85 4.5 4.5 8-9" className={ink} />
    </>
  ),
  audit: (
    <>
      <path d="M38 14v84" className={guide} strokeDasharray="3 3" />
      {[14, 44, 74].map((y, index) => (
        <g key={y}>
          <circle cx="38" cy={y + 12} r="5" className={frame} />
          <circle cx="38" cy={y + 12} r="1.5" className={ink} />
          <rect x="54" y={y} width="84" height="24" rx="5" className={frame} />
          <path
            d={`M64 ${y + 9}h${index === 1
              ? 44
              : 32}`}
            className={ink}
          />
          <path
            d={`M64 ${y + 16}h${index === 1
              ? 24
              : 60}`}
            className={guide}
          />
        </g>
      ))}
    </>
  ),
  allClear: (
    <>
      <circle cx="80" cy="56" r="50" className={guide} strokeDasharray="2 4" />
      <circle cx="80" cy="56" r="37" className={guide} />
      <path d="M80 28 103 36v18c0 14-9 24-23 29-14-5-23-15-23-29V36Z" className={frame} />
      <path d="m69.5 55 7.5 7.5 14-15" className="fill-none stroke-ok" strokeWidth="2.5" />
      <path d="M8 56h22M130 56h22" className={guide} />
    </>
  ),
}

/** Decorative geometric line art; always pair it with a text message. */
export function EmptyStateGraphic({ kind, className }: { kind: EmptyStateKind, className?: string }) {
  return (
    <svg
      viewBox="0 0 160 112"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('h-28 w-40 shrink-0', className)}
      aria-hidden
    >
      {art[kind]}
    </svg>
  )
}

// --- Metrics ---

type MeterProps = {
  value: number
  max: number
  tone?: Tone
  /** Accessible name of the meter. */
  label: string
  className?: string
}

/** Thin horizontal progress bar. */
export function Meter({ value, max, tone = 'ok', label, className }: MeterProps) {
  const percent = max > 0
    ? Math.min(100, Math.max(0, (value / max) * 100))
    : 0
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className={cn('block h-1.5 w-full overflow-hidden rounded-full bg-muted', className)}
    >
      <span className={cn('block h-full rounded-full', toneFill[tone])} style={{ width: `${percent}%` }} />
    </span>
  )
}

export type MetricSegment = {
  label: string
  value: number
  tone: Tone
}

type MetricCardProps = {
  label: ReactNode
  value: ReactNode
  icon: LucideIcon
  /** Tints the icon box. */
  tone?: Tone
  /** Muted text on the value baseline, e.g. "of 12". */
  hint?: ReactNode
  /** Single progress bar under the value. */
  progress?: { value: number, max: number, label: string, tone?: Tone }
  /** Stacked bar with a legend; zero values stay listed but muted. */
  breakdown?: MetricSegment[]
  footer?: ReactNode
  /** Makes the whole card a link. Do not nest links inside `footer` then. */
  href?: string
  className?: string
}

/** Stat card: label and icon box, a large tabular number, then optional bar and footer. */
export function MetricCard({
  label,
  value,
  icon,
  tone = 'neutral',
  hint,
  progress,
  breakdown,
  footer,
  href,
  className,
}: MetricCardProps) {
  const total = breakdown?.reduce((sum, segment) => sum + segment.value, 0) ?? 0
  const body = (
    <>
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0 truncate pt-1.5 text-data font-medium text-muted-foreground">{label}</span>
        <IconBox icon={icon} tone={tone} />
      </span>
      <span className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {hint
          ? <span className="min-w-0 truncate text-data text-faint">{hint}</span>
          : null}
      </span>
      {progress
        ? <Meter {...progress} className="mt-1" />
        : null}
      {breakdown
        ? (
            <span className="mt-1 flex flex-col gap-2.5">
              <span className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted" aria-hidden>
                {breakdown.map(segment => segment.value > 0 && total > 0
                  ? (
                      <span
                        key={segment.label}
                        className={cn('h-full', toneFill[segment.tone])}
                        style={{ width: `${(segment.value / total) * 100}%` }}
                      />
                    )
                  : null)}
              </span>
              <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {breakdown.map(segment => (
                  <span key={segment.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <span
                      className={cn('h-2.5 w-0.5 rounded-full', toneFill[segment.value > 0
                        ? segment.tone
                        : 'neutral'])}
                      aria-hidden
                    />
                    <span className="text-faint">{segment.label}</span>
                    <span className={cn('font-medium tabular-nums', segment.value > 0
                      ? toneText[segment.tone]
                      : 'text-faint')}
                    >
                      {segment.value}
                    </span>
                  </span>
                ))}
              </span>
            </span>
          )
        : null}
      {footer
        ? <span className="mt-auto flex min-h-5 items-center gap-1.5 border-t border-border pt-2.5 text-xs text-faint">{footer}</span>
        : null}
    </>
  )

  const classes = cn(
    'flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-4 shadow-xs transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm',
    className,
  )
  if (href?.startsWith('#'))
    return <a href={href} className={classes}>{body}</a>
  return href
    ? <Link to={href} className={classes}>{body}</Link>
    : <div className={classes}>{body}</div>
}
