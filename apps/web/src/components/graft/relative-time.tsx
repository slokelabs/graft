import { useTranslations } from 'use-intl'
import { useNow } from '@/components/providers/now'
import { Tooltip } from '@/components/ui/tooltip'
import { formatUtc } from '@/lib/format'
import { useDuration } from '@/lib/hooks'
import { cn } from '@/lib/utils'

type RelativeTimeProps = {
  value: number | null | undefined
  /** Shown when there is no value. */
  fallback?: string
  className?: string
}

export function RelativeTime({ value, fallback = '—', className }: RelativeTimeProps) {
  const t = useTranslations('time')
  const duration = useDuration()
  const now = useNow()

  if (value == null)
    return <span className="text-faint">{fallback}</span>

  const delta = value - now
  const label
    = Math.abs(delta) < 5000
      ? t('now')
      : delta < 0
        ? t('ago', {
            value: duration(delta),
          })
        : t('in', {
            value: duration(delta),
          })

  return (
    <Tooltip content={<span className="font-data">{formatUtc(value)}</span>}>
      <time
        dateTime={new Date(value).toISOString()}
        tabIndex={0}
        className={cn('whitespace-nowrap tabular-nums', className)}
      >
        {label}
      </time>
    </Tooltip>
  )
}
