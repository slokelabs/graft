import type { ComponentProps } from 'react'
import * as SeparatorPrimitive from '@radix-ui/react-separator'
import { cn } from '@/lib/utils'

export function Badge({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      className={cn(
        'inline-flex h-5.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-muted/60 px-1.5 text-xs font-medium text-muted-foreground [&_svg]:size-3 [&_svg]:shrink-0',
        className,
      )}
      {...props}
    />
  )
}

export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('animate-pulse rounded-sm bg-muted', className)} {...props} />
}

export function Separator({
  className,
  ...props
}: ComponentProps<typeof SeparatorPrimitive.Root>) {
  return <SeparatorPrimitive.Root className={cn('h-px w-full bg-border', className)} {...props} />
}

export function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-sm border border-border bg-muted px-1.5 font-mono text-[0.6875rem] leading-none font-medium text-muted-foreground [&_svg]:size-3 [&_svg]:shrink-0',
        className,
      )}
      {...props}
    />
  )
}
