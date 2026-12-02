import { useRef, useState } from 'react'
import { useTranslations } from 'use-intl'
import { formatFingerprint, truncateMiddle } from '@/lib/format'
import { cn } from '@/lib/utils'
import { CopyButton } from './copy-button'

type FingerprintProps = {
  value: string | null | undefined
  head?: number
  tail?: number
  className?: string
}

export function Fingerprint({ value, head = 8, tail = 5, className }: FingerprintProps) {
  const t = useTranslations('fingerprint')
  const [expanded, setExpanded] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)

  if (!value)
    return <span className="text-faint">—</span>

  const formatted = formatFingerprint(value)
  return (
    <span className={cn('inline-flex max-w-full items-start gap-0.5', className)}>
      <button
        ref={ref}
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          setExpanded(open => !open)
        }}
        aria-expanded={expanded}
        title={expanded
          ? t('collapse')
          : t('expand')}
        className={cn(
          'min-w-0 rounded-sm text-left font-data',
          expanded ? 'break-all' : 'whitespace-nowrap',
        )}
      >
        {expanded
          ? formatted
          : truncateMiddle(formatted, head, tail)}
      </button>
      <CopyButton value={value} fallbackRef={ref} ariaLabel={t('copy')} className="-my-1" />
    </span>
  )
}
