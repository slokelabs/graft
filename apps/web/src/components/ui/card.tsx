import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/** White surface with a hairline border and an ultra-subtle shadow. */
export function Card({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex min-w-0 flex-col rounded-lg border border-border bg-card text-card-foreground shadow-xs', className)}
      {...props}
    />
  )
}

/** Title row; put `CardTitle` first and an optional action last. */
export function CardHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex min-h-12 items-center justify-between gap-3 border-b border-border px-4 py-2', className)}
      {...props}
    />
  )
}

export function CardTitle({ className, ...props }: ComponentProps<'h3'>) {
  return <h3 className={cn('flex min-w-0 items-center gap-2 text-sm font-semibold [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-faint', className)} {...props} />
}

export function CardDescription({ className, ...props }: ComponentProps<'p'>) {
  return <p className={cn('text-muted-foreground', className)} {...props} />
}

export function CardContent({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('p-4', className)} {...props} />
}

export function CardFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('mt-auto flex min-h-11 flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-muted-foreground', className)}
      {...props}
    />
  )
}
