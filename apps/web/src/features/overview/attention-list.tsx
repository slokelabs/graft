import type { AttentionItem } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowRight,
  CalendarClock,
  CircleDashed,
  CircleX,
  Clock,
  RefreshCw,
  ServerCrash,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { EmptyStateGraphic, IconBox } from '@/components/graft/graphics'
import { RelativeTime } from '@/components/graft/relative-time'
import { StatusPill } from '@/components/graft/status-badge'
import { useCanWrite } from '@/components/providers/instance'
import { useNow } from '@/components/providers/now'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { apiRequest } from '@/lib/api-client'
import { useAction } from '@/lib/hooks'
import { cn } from '@/lib/utils'

const RETRYABLE = /fail|error|expir/i

/** Icon of the reason pill, matched against the reason code in order. */
const reasonIcons: Array<[RegExp, LucideIcon]> = [
  [/fail|error/, CircleX],
  [/expired/, ShieldAlert],
  [/expiring|silent/, Clock],
  [/never_seen/, CircleDashed],
]

function Row({ item }: { item: AttentionItem }) {
  const t = useTranslations('overview.attention')
  const canWrite = useCanWrite()
  const now = useNow()
  const { pending, run } = useAction()
  const [started, setStarted] = useState(false)

  const key = `reason.${item.reasonCode}` as Parameters<typeof t.has>[0]
  const reason = t.has(key)
    ? t(key as 'title')
    : null
  const href = item.kind === 'certificate'
    ? `/certificates/${item.targetId}`
    : `/hosts/${item.targetId}`
  const retry = canWrite && item.kind === 'certificate' && RETRYABLE.test(item.reasonCode)
  const tone = item.severity === 'critical'
    ? 'bad'
    : 'warn'
  const icon = item.kind === 'host'
    ? ServerCrash
    : item.severity === 'critical'
      ? ShieldAlert
      : TriangleAlert
  const reasonIcon = reasonIcons.find(([pattern]) => pattern.test(item.reasonCode))?.[1] ?? TriangleAlert

  return (
    <li className="grid min-h-15 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-3 transition-colors last:border-b-0 hover:bg-muted/50 xl:grid-cols-[auto_minmax(0,15rem)_minmax(0,1fr)_8rem_6.5rem]">
      <IconBox icon={icon} tone={tone} label={t(`severity.${item.severity}`)} />
      <Link to={href} title={item.targetName} className="min-w-0 truncate font-data font-medium hover:underline">
        {item.targetName}
      </Link>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 max-xl:col-span-2 max-xl:col-start-2 max-xl:row-start-2 xl:flex-nowrap">
        {reason
          ? <StatusPill tone={tone} icon={reasonIcon} label={reason} />
          : null}
        {item.detail
          ? (
              <span title={item.detail} className="line-clamp-2 min-w-0 text-data break-words text-muted-foreground">
                {item.detail}
              </span>
            )
          : null}
      </span>
      <span
        className={cn(
          'flex items-center gap-1.5 text-data whitespace-nowrap text-muted-foreground max-xl:col-span-2 max-xl:col-start-2',
          !(item.nextActionAt && item.nextActionAt > now) && 'max-xl:hidden',
        )}
      >
        {item.nextActionAt && item.nextActionAt > now
          ? (
              <>
                <CalendarClock className="size-3.5 shrink-0 text-faint" aria-hidden />
                {t('next')}
                <RelativeTime value={item.nextActionAt} />
              </>
            )
          : null}
      </span>
      <span className="justify-self-end max-xl:col-start-3 max-xl:row-start-1">
        {retry
          ? (
              <Button
                variant="outline"
                size="sm"
                disabled={pending || started}
                onClick={() =>
                  run(
                    () =>
                      apiRequest(`/api/v1/admin/certificates/${item.targetId}/renew`, {
                        method: 'POST',
                      }),
                    {
                      success: t('retryStarted'),
                      onSuccess: () => setStarted(true),
                    },
                  ).then(() => setStarted(false))}
              >
                <RefreshCw className={cn(pending && 'animate-spin')} aria-hidden />
                {t('retry')}
              </Button>
            )
          : (
              <Button variant="outline" size="sm" asChild>
                <Link to={href}>
                  {t('view')}
                  <ArrowRight aria-hidden />
                </Link>
              </Button>
            )}
      </span>
    </li>
  )
}

export function AttentionList({
  items,
  nextRenewalAt,
}: {
  items: AttentionItem[]
  nextRenewalAt: number | null
}) {
  const t = useTranslations('overview.attention')

  if (items.length === 0) {
    return (
      <Card className="flex-row flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <EmptyStateGraphic kind="allClear" className="h-16 w-24" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="font-semibold">{t('none')}</p>
          {nextRenewalAt
            ? (
                <p className="flex items-center gap-1.5 text-data text-muted-foreground">
                  <CalendarClock className="size-3.5 shrink-0 text-faint" aria-hidden />
                  {t('nextRenewal')}
                  <RelativeTime value={nextRenewalAt} />
                </p>
              )
            : null}
        </div>
      </Card>
    )
  }

  // Soonest impact first; items without a time keep severity order after them.
  const sorted = [...items].sort(
    (a, b) =>
      Number(b.severity === 'critical') - Number(a.severity === 'critical')
      || (a.nextActionAt ?? Infinity) - (b.nextActionAt ?? Infinity),
  )

  return (
    <Card className="overflow-hidden">
      <ul>
        {sorted.map(item => (
          <Row key={item.id} item={item} />
        ))}
      </ul>
    </Card>
  )
}
