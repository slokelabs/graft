import type { HorizonTick } from '@graft/contract'
import type { ComponentProps } from 'react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { useNow } from '@/components/providers/now'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip } from '@/components/ui/tooltip'
import { formatDate } from '@/lib/format'
import { useDuration } from '@/lib/hooks'
import { cn } from '@/lib/utils'

const DAYS = 90
const DAY_MS = 86_400_000
/** Width of the shaded renewal-soon zone: about a quarter of the axis. */
const SOON_DAYS = 22
const GRID_DAYS = [0, 15, 30, 45, 60, 75, DAYS]
/** Ticks closer than this share of the axis are merged. */
const CLUSTER_PERCENT = 2.5
/** Tooltips list at most this many certificates; the popover lists all of them. */
const TOOLTIP_LIMIT = 5

/* Vertical geometry in pixels. Horizontal positions are percentages, so nothing distorts. */
const HEIGHT = 128
const BASELINE = 100
const EMPTY_HEIGHT = 40
const EMPTY_BASELINE = 12
const MARKER_WIDTH = 24
const MARKER_HEIGHT = 80
const NODE_X = MARKER_WIDTH / 2
const NODE_Y = 30

type Placed = { tick: HorizonTick, position: number }
type Cluster = { position: number, ticks: HorizonTick[] }
type Level = 'ok' | 'warn' | 'bad'

const levels: Level[] = ['ok', 'warn', 'bad']

const markStyles: Record<Level, { node: string, stem: string, halo: string }> = {
  ok: { node: 'fill-ok', stem: 'stroke-ok/50', halo: 'fill-ok/20' },
  warn: { node: 'fill-warn', stem: 'stroke-warn/50', halo: 'fill-warn/20' },
  bad: { node: 'fill-bad', stem: 'stroke-bad/50', halo: 'fill-bad/20' },
}

const percent = (day: number) => `${(day / DAYS) * 100}%`

function cluster(placed: Placed[]): Cluster[] {
  const clusters: Cluster[] = []
  for (const { tick, position } of [...placed].sort((a, b) => a.position - b.position)) {
    const last = clusters[clusters.length - 1]
    if (last && position - last.position < CLUSTER_PERCENT) {
      last.ticks.push(tick)
    }
    else {
      clusters.push({
        position,
        ticks: [tick],
      })
    }
  }
  return clusters
}

/** The worst state in the group decides its color and shape. */
function levelOf(ticks: HorizonTick[]): Level {
  if (ticks.some(t => t.validity === 'expired' || t.operation === 'failed'))
    return 'bad'
  if (ticks.some(t => t.validity === 'expiring'))
    return 'warn'
  return 'ok'
}

/** Circle, diamond or square, so the state never depends on color alone. */
function Node({ level, x, y }: { level: Level, x: number, y: number }) {
  const className = cn('stroke-card', markStyles[level].node)
  if (level === 'warn')
    return <path d={`M${x} ${y - 7.5}L${x + 7.5} ${y}L${x} ${y + 7.5}L${x - 7.5} ${y}Z`} className={className} strokeWidth="2" strokeLinejoin="round" />
  if (level === 'bad')
    return <rect x={x - 6} y={y - 6} width="12" height="12" rx="2" className={className} strokeWidth="2" />
  return <circle cx={x} cy={y} r="6.5" className={className} strokeWidth="2" />
}

function Glyph({ level }: { level: Level }) {
  return (
    <svg width="16" height="16" className="shrink-0" aria-hidden>
      <Node level={level} x={8} y={8} />
    </svg>
  )
}

function Lollipop({ level, count }: { level: Level, count: number }) {
  const styles = markStyles[level]
  const badgeWidth = Math.max(18, 10 + String(count).length * 7)
  return (
    <svg width={MARKER_WIDTH} height={MARKER_HEIGHT} className="block overflow-visible" aria-hidden>
      <line x1={NODE_X} x2={NODE_X} y1={NODE_Y} y2={MARKER_HEIGHT} strokeWidth="2" className={styles.stem} />
      <circle
        cx={NODE_X}
        cy={NODE_Y}
        r="12"
        className={cn('opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 group-data-[state=open]:opacity-100', styles.halo)}
      />
      <Node level={level} x={NODE_X} y={NODE_Y} />
      {count > 1
        ? (
            <>
              <rect
                x={NODE_X - badgeWidth / 2}
                y="1"
                width={badgeWidth}
                height="16"
                rx="8"
                className="fill-card stroke-border-strong"
              />
              <text x={NODE_X} y="9" dy="0.35em" textAnchor="middle" className="fill-foreground font-mono text-[0.6875rem] font-semibold">
                {count}
              </text>
            </>
          )
        : null}
    </svg>
  )
}

function ClusterButton({ ticks, className, ...props }: { ticks: HorizonTick[] } & ComponentProps<'button'>) {
  return (
    <button type="button" {...props} className={cn('group block rounded-sm', className)}>
      <Lollipop level={levelOf(ticks)} count={ticks.length} />
    </button>
  )
}

/** Gridlines, renewal-soon zone, baseline and day labels. */
function Axis({ empty }: { empty: boolean }) {
  const t = useTranslations('overview.horizon')
  const height = empty
    ? EMPTY_HEIGHT
    : HEIGHT
  const baseline = empty
    ? EMPTY_BASELINE
    : BASELINE
  const top = empty
    ? baseline - 6
    : 4

  return (
    <svg width="100%" height={height} className="block overflow-visible" aria-hidden>
      {empty
        ? null
        : (
            <>
              <rect x="0" y={top} width={percent(SOON_DAYS)} height={baseline - top} className="fill-warn/7" />
              <line x1={percent(SOON_DAYS)} x2={percent(SOON_DAYS)} y1={top} y2={baseline} className="stroke-warn/30" />
              <text x={percent(SOON_DAYS)} dx="-6" y={top + 12} textAnchor="end" className="fill-faint font-mono text-[0.6875rem]">
                {`≤ ${SOON_DAYS}d`}
              </text>
            </>
          )}
      {GRID_DAYS.map(day => (
        <line
          key={day}
          x1={percent(day)}
          x2={percent(day)}
          y1={top}
          y2={baseline + 5}
          className={day === 0
            ? 'stroke-control'
            : 'stroke-border'}
        />
      ))}
      <line x1="0" x2="100%" y1={baseline} y2={baseline} className="stroke-border-strong" />
      {GRID_DAYS.map((day, index) => (
        <text
          key={day}
          x={percent(day)}
          y={baseline + 22}
          textAnchor="middle"
          // Every other label is dropped on narrow screens.
          className={cn(
            'text-xs tabular-nums',
            day === 0
              ? 'fill-foreground font-medium'
              : 'fill-faint',
            index % 2 === 1 && 'max-sm:hidden',
          )}
        >
          {day === 0
            ? t('today')
            : t('offset', { days: day })}
        </text>
      ))}
    </svg>
  )
}

export function Horizon({ ticks }: { ticks: HorizonTick[] }) {
  const t = useTranslations('overview.horizon')
  const status = useTranslations('status')
  const time = useTranslations('time')
  const duration = useDuration()
  const now = useNow()

  const placed = ticks
    // Certificates without an issued version have no expiry to place on the axis.
    .filter(tick =>
      tick.notAfter <= now + DAYS * DAY_MS
      && tick.validity !== 'revoked'
      && tick.validity !== 'none')
    .map(tick => ({
      tick,
      position: Math.max(0, ((tick.notAfter - now) / (DAYS * DAY_MS)) * 100),
    }))
  const empty = placed.length === 0

  const remaining = (tick: HorizonTick) => {
    const delta = tick.notAfter - now
    return time(delta < 0
      ? 'ago'
      : 'in', {
      value: duration(delta),
    })
  }

  const describe = (tick: HorizonTick) => (
    <span className="flex min-w-0 items-start gap-2">
      <span className="mt-0.5 flex">
        <Glyph level={levelOf([tick])} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="font-data [overflow-wrap:anywhere]">{tick.commonName}</span>
        <span className="font-semibold tabular-nums">{remaining(tick)}</span>
        <span className="text-xs text-faint">
          {t('expiresOn', {
            date: formatDate(tick.notAfter),
          })}
          {tick.operation === 'failed'
            ? ` · ${status('failed')}`
            : ''}
        </span>
      </span>
    </span>
  )

  const summarize = (group: HorizonTick[]) => (
    <span className="flex flex-col gap-1">
      <span className="font-semibold">{t('cluster', { count: group.length })}</span>
      {group.slice(0, TOOLTIP_LIMIT).map(tick => (
        <span key={tick.certificateId} className="flex items-center gap-2">
          <Glyph level={levelOf([tick])} />
          <span className="min-w-0 truncate font-data">{tick.commonName}</span>
          <span className="ml-auto shrink-0 pl-2 tabular-nums">{remaining(tick)}</span>
        </span>
      ))}
      {group.length > TOOLTIP_LIMIT
        ? <span className="text-faint">{`+${group.length - TOOLTIP_LIMIT}`}</span>
        : null}
    </span>
  )

  const legend: Record<Level, string> = {
    ok: status('valid'),
    warn: status('expiring'),
    bad: `${status('expired')} / ${status('failed')}`,
  }

  return (
    <Card>
      <CardContent className="px-7 pb-2">
        <div className="relative">
          <Axis empty={empty} />
          {cluster(placed).map((group) => {
            const first = group.ticks[0]
            if (!first)
              return null
            return (
              <div
                key={first.certificateId}
                className="absolute -translate-x-1/2 hover:z-10 focus-within:z-10"
                style={{
                  left: `${group.position}%`,
                  top: BASELINE - MARKER_HEIGHT,
                }}
              >
                {group.ticks.length === 1
                  ? (
                      <Tooltip content={describe(first)}>
                        <Link
                          to={`/certificates/${first.certificateId}`}
                          aria-label={`${t('tick', {
                            name: first.commonName,
                            date: formatDate(first.notAfter),
                          })} · ${legend[levelOf(group.ticks)]}`}
                          className="group block rounded-sm"
                        >
                          <Lollipop level={levelOf(group.ticks)} count={1} />
                        </Link>
                      </Tooltip>
                    )
                  : (
                      <Popover>
                        <Tooltip content={summarize(group.ticks)}>
                          <PopoverTrigger asChild>
                            <ClusterButton
                              ticks={group.ticks}
                              aria-label={t('cluster', { count: group.ticks.length })}
                            />
                          </PopoverTrigger>
                        </Tooltip>
                        <PopoverContent className="w-72">
                          <ul className="max-h-72 overflow-y-auto">
                            {group.ticks.map(tick => (
                              <li key={tick.certificateId}>
                                <Link
                                  to={`/certificates/${tick.certificateId}`}
                                  className="block rounded-md px-2 py-1.5 hover:bg-muted"
                                >
                                  {describe(tick)}
                                </Link>
                              </li>
                            ))}
                          </ul>
                        </PopoverContent>
                      </Popover>
                    )}
              </div>
            )
          })}
        </div>
        {empty
          ? <p className="pb-2 text-center text-data text-faint">{t('empty')}</p>
          : null}
      </CardContent>
      {empty
        ? null
        : (
            <CardFooter className="gap-x-4 text-xs">
              {levels.map(level => (
                <span key={level} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <Glyph level={level} />
                  {legend[level]}
                </span>
              ))}
            </CardFooter>
          )}
    </Card>
  )
}
