import type { ReactNode } from 'react'
import { Terminal } from 'lucide-react'
import { useRef } from 'react'
import { useTranslations } from 'use-intl'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { CopyButton } from './copy-button'

type CommandBlockProps = {
  /** Valid shell, copied exactly as shown. Prompts are never included. */
  command: string
  caption?: ReactNode
  onCopied?: () => void
  className?: string
}

export function CommandBlock({ command, caption, onCopied, className }: CommandBlockProps) {
  const t = useTranslations('common')
  const ref = useRef<HTMLElement>(null)
  return (
    <figure className={cn('overflow-hidden rounded-lg border border-border bg-muted/70', className)}>
      <div className="flex items-start gap-3 py-2 pr-2 pl-3.5">
        <Terminal className="mt-2 size-4 shrink-0 text-faint" aria-hidden />
        <pre className="min-w-0 flex-1 py-1.5 font-data whitespace-pre-wrap [overflow-wrap:anywhere]">
          <code ref={ref} onCopy={() => onCopied?.()}>
            {command}
          </code>
        </pre>
        <CopyButton
          value={command}
          fallbackRef={ref}
          label={t('copy')}
          variant="outline"
          onCopied={onCopied}
        />
      </div>
      {caption
        ? (
            <figcaption className="border-t border-border bg-card px-3.5 py-2.5 text-data text-muted-foreground">
              {caption}
            </figcaption>
          )
        : null}
    </figure>
  )
}

export type CommandTab = {
  id: string
  label: string
  content: ReactNode
}

export function CommandTabs({ tabs }: { tabs: CommandTab[] }) {
  return (
    <Tabs defaultValue={tabs[0]?.id}>
      <TabsList>
        {tabs.map(tab => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map(tab => (
        <TabsContent key={tab.id} value={tab.id} className="flex flex-col gap-3 pt-3">
          {tab.content}
        </TabsContent>
      ))}
    </Tabs>
  )
}
