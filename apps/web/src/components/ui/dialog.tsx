import type { ComponentProps, ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useTranslations } from 'use-intl'
import { cn } from '@/lib/utils'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close

type PanelProps = Omit<ComponentProps<typeof DialogPrimitive.Content>, 'title'> & {
  title: ReactNode
  description?: ReactNode
  footer?: ReactNode
  side?: 'center' | 'right' | 'left'
}

export function DialogContent({
  title,
  description,
  footer,
  side = 'center',
  className,
  children,
  ...props
}: PanelProps) {
  const t = useTranslations('common')
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-overlay" />
      <DialogPrimitive.Content
        className={cn(
          'fixed z-50 flex flex-col border-border bg-popover shadow-xl outline-none',
          side === 'center'
          && 'top-[12vh] left-1/2 max-h-[76vh] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 overflow-hidden rounded-xl border',
          side === 'right' && 'inset-y-0 right-0 w-full max-w-md border-l',
          side === 'left' && 'inset-y-0 left-0 w-64 border-r',
          className,
        )}
        {...(description
          ? {}
          : { 'aria-describedby': undefined })}
        {...props}
      >
        <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-3.5">
          <div className="min-w-0">
            <DialogPrimitive.Title className="text-base font-semibold">
              {title}
            </DialogPrimitive.Title>
            {description
              ? (
                  <DialogPrimitive.Description className="mt-1 text-pretty text-muted-foreground">
                    {description}
                  </DialogPrimitive.Description>
                )
              : null}
          </div>
          <DialogPrimitive.Close
            className="-my-0.5 -mr-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-faint transition-colors hover:bg-muted hover:text-foreground"
            aria-label={t('close')}
          >
            <X className="size-4" />
          </DialogPrimitive.Close>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        {footer
          ? (
              <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/40 px-5 py-3">
                {footer}
              </footer>
            )
          : null}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}
