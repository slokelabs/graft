import type { ReactNode } from 'react'
import { KeyRound } from 'lucide-react'
import { useRef } from 'react'
import { useTranslations } from 'use-intl'
import { CopyButton } from './copy-button'

type SecretRevealProps = {
  /** Held in component state only: never place it in a URL, storage or cache. */
  value: string
  notice: ReactNode
  onCopied?: () => void
}

export function SecretReveal({ value, notice, onCopied }: SecretRevealProps) {
  const t = useTranslations('secret')
  const ref = useRef<HTMLElement>(null)
  return (
    <div className="overflow-hidden rounded-lg border border-border-strong bg-card shadow-sm">
      <div className="flex items-start gap-3 py-2.5 pr-2.5 pl-4">
        <KeyRound className="mt-2 size-4 shrink-0 text-faint" aria-hidden />
        <code
          ref={ref}
          onCopy={() => onCopied?.()}
          className="min-w-0 flex-1 py-1.5 font-data break-all select-all"
        >
          {value}
        </code>
        <CopyButton
          value={value}
          fallbackRef={ref}
          label={t('copy')}
          variant="default"
          onCopied={onCopied}
        />
      </div>
      <p className="border-t border-border bg-muted/50 px-4 py-2.5 text-data text-muted-foreground">{notice}</p>
    </div>
  )
}
