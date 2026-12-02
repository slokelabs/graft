import type { CertificateValidity } from '@graft/contract'
import { useId } from 'react'
import { useTranslations } from 'use-intl'
import { useNow } from '@/components/providers/now'
import { Tooltip } from '@/components/ui/tooltip'
import { formatDate, formatUtc } from '@/lib/format'
import { useDuration } from '@/lib/hooks'
import { cn } from '@/lib/utils'

const fillClass: Record<CertificateValidity, string> = {
  valid: 'text-ok',
  expiring: 'text-warn',
  expired: 'text-bad',
  revoked: 'text-faint',
  none: 'text-faint',
}

const labelClass: Record<CertificateValidity, string> = {
  valid: 'text-muted-foreground',
  expiring: 'font-medium text-warn',
  expired: 'font-medium text-bad',
  revoked: 'text-faint',
  none: 'text-faint',
}

type ExpiryBarProps = {
  notBefore: number | null | undefined
  notAfter: number | null | undefined
  /** Start of the renewal window, as decided by the server. */
  renewsAt: number | null | undefined
  validity: CertificateValidity
  /** `compact` is the 160px table form; `full` spans its container. */
  size?: 'compact' | 'full'
}

const clamp = (value: number) => Math.min(100, Math.max(0, value))

export function ExpiryBar({
  notBefore,
  notAfter,
  renewsAt,
  validity,
  size = 'compact',
}: ExpiryBarProps) {
  const t = useTranslations('expiry')
  const duration = useDuration()
  const now = useNow()
  const patternId = useId()

  if (notBefore == null || notAfter == null) {
    return <span className="whitespace-nowrap text-faint">{t('notIssued')}</span>
  }

  const total = Math.max(1, notAfter - notBefore)
  const position = (time: number) => clamp(((time - notBefore) / total) * 100)
  const elapsed = validity === 'expired'
    ? 100
    : position(now)
  const windowStart = renewsAt == null
    ? null
    : position(renewsAt)
  const remaining = notAfter - now
  const label
    = validity === 'revoked'
      ? t('revoked')
      : remaining <= 0
        ? t('expiredShort')
        : duration(remaining)
  const summary = t('summary', {
    issued: formatDate(notBefore),
    expires: formatDate(notAfter),
    remaining: label,
  })

  const bar = (
    <svg
      role="img"
      aria-label={summary}
      className={cn(
        'block overflow-hidden rounded-full bg-muted ring-1 ring-border ring-inset',
        size === 'compact'
          ? 'h-1.5 w-36 shrink-0'
          : 'h-2.5 w-full',
        fillClass[validity],
      )}
    >
      <defs>
        <pattern
          id={patternId}
          width="4"
          height="4"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="1.5" height="4" className="fill-faint" opacity="0.55" />
        </pattern>
      </defs>
      <rect width={`${elapsed}%`} height="100%" fill="currentColor" />
      {windowStart === null
        ? null
        : (
            <>
              <rect x={`${windowStart}%`} width={`${100 - windowStart}%`} height="100%" fill={`url(#${patternId})`} />
              <rect x={`${windowStart}%`} width="1" height="100%" className="fill-faint" />
            </>
          )}
    </svg>
  )

  return (
    <Tooltip
      content={(
        <dl className="grid grid-cols-[auto_auto] gap-x-3">
          <dt className="text-faint">{t('issued')}</dt>
          <dd className="font-data">{formatUtc(notBefore)}</dd>
          {renewsAt == null
            ? null
            : (
                <>
                  <dt className="text-faint">{t('renews')}</dt>
                  <dd className="font-data">{formatUtc(renewsAt)}</dd>
                </>
              )}
          <dt className="text-faint">{t('expires')}</dt>
          <dd className="font-data">{formatUtc(notAfter)}</dd>
        </dl>
      )}
    >
      {size === 'compact'
        ? (
            <span tabIndex={0} className="inline-flex h-6 items-center gap-2.5 rounded-sm">
              {bar}
              <span className={cn('min-w-14 font-data whitespace-nowrap', labelClass[validity])}>{label}</span>
            </span>
          )
        : (
            <span tabIndex={0} className="block rounded-full">
              {bar}
            </span>
          )}
    </Tooltip>
  )
}
