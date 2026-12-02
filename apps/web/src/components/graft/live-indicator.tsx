import type { LucideIcon } from 'lucide-react'
import type { Tone } from './tones'
import { RefreshCw, WifiOff } from 'lucide-react'
import { useTranslations } from 'use-intl'
import { useLive } from '@/components/providers/live'
import { Tooltip } from '@/components/ui/tooltip'
import { formatTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { IconBox } from './graphics'
import { toneText } from './tones'

/** Only degraded streams surface in the sidebar. A healthy stream stays quiet. */
const states: Record<'reconnecting' | 'stale', {
  tone: Tone
  icon: LucideIcon
  label: 'reconnecting' | 'offline'
  spin?: boolean
}> = {
  reconnecting: {
    tone: 'warn',
    icon: RefreshCw,
    label: 'reconnecting',
    spin: true,
  },
  stale: { tone: 'bad', icon: WifiOff, label: 'offline' },
}

type LiveIndicatorProps = {
  /** Applied to the text column. */
  labelClassName?: string
  /** Collapses to the icon alone between 768px and 1024px. */
  rail?: boolean
  className?: string
}

/** Reconnecting or offline state of the server event stream. Renders nothing while healthy. */
export function LiveIndicator({ labelClassName, rail, className }: LiveIndicatorProps) {
  const t = useTranslations('live')
  const { status, lastEventAt } = useLive()
  if (status === 'live' || status === 'connecting')
    return null

  const { tone, icon, label, spin } = states[status]
  const text = t(label)

  return (
    <Tooltip
      side={rail ? 'right' : 'top'}
      content={(
        <div className="flex max-w-64 flex-col gap-1.5 py-0.5">
          <p className="font-medium">{t('stream.title')}</p>
          <p className="text-muted-foreground">{t(`stream.${status}`)}</p>
          {lastEventAt === null
            ? null
            : (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 border-t border-border pt-1.5">
                  <dt className="text-faint">{t('stream.lastEvent')}</dt>
                  <dd className="font-data">
                    {t('stream.time', {
                      time: formatTime(lastEventAt),
                    })}
                  </dd>
                </dl>
              )}
        </div>
      )}
    >
      <div
        tabIndex={0}
        className={cn(
          'flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-card p-2 shadow-xs transition-colors hover:border-border-strong',
          rail && 'max-lg:justify-center max-lg:border-transparent max-lg:bg-transparent max-lg:p-0 max-lg:shadow-none',
          className,
        )}
      >
        <IconBox icon={icon} tone={tone} spin={spin} />
        <span className={cn('flex min-w-0 flex-1 flex-col', labelClassName)}>
          <span role="status" className={cn('truncate text-xs font-medium', toneText[tone])}>
            {text}
          </span>
        </span>
      </div>
    </Tooltip>
  )
}
