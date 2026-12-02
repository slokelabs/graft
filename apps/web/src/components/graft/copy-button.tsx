import type { RefObject } from 'react'
import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslations } from 'use-intl'
import { Button } from '@/components/ui/button'
import { copyText, selectElement } from '@/lib/clipboard'
import { cn } from '@/lib/utils'

type CopyButtonProps = {
  value: string
  /** Element selected when the clipboard is unavailable. */
  fallbackRef?: RefObject<HTMLElement | null>
  /** Visible label; omit for an icon-only button. */
  label?: string
  ariaLabel?: string
  variant?: 'ghost' | 'outline' | 'default'
  onCopied?: () => void
  className?: string
}

export function CopyButton({
  value,
  fallbackRef,
  label,
  ariaLabel,
  variant = 'ghost',
  onCopied,
  className,
}: CopyButtonProps) {
  const t = useTranslations('common')
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timerRef.current), [])

  const copy = async () => {
    if (!(await copyText(value))) {
      selectElement(fallbackRef?.current ?? null)
      toast(t('copyManually'))
      return
    }
    setCopied(true)
    onCopied?.()
    window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(setCopied, 1500, false)
  }

  const Icon = copied ? Check : Copy
  return (
    <Button
      variant={variant}
      size={label ? 'sm' : 'icon-sm'}
      onClick={(event) => {
        event.stopPropagation()
        void copy()
      }}
      aria-label={label
        ? undefined
        : (ariaLabel ?? t('copy'))}
      title={label
        ? undefined
        : copied
          ? t('copied')
          : (ariaLabel ?? t('copy'))}
      className={cn(!label && 'text-faint hover:text-foreground', className)}
    >
      <Icon />
      {label
        ? (
            <span aria-live="polite">
              {copied
                ? t('copied')
                : label}
            </span>
          )
        : null}
    </Button>
  )
}
