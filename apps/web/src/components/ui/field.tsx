import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

type FieldProps = {
  label: ReactNode
  htmlFor?: string
  hint?: ReactNode
  error?: ReactNode
  children: ReactNode
  className?: string
}

export function Field({ label, htmlFor, hint, error, children, className }: FieldProps) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="font-medium text-foreground">
        {label}
      </label>
      {children}
      {error
        ? (
            <p
              id={htmlFor
                ? `${htmlFor}-error`
                : undefined}
              role="alert"
              className="text-data text-bad"
            >
              {error}
            </p>
          )
        : null}
      {hint
        ? <p className="text-data text-faint">{hint}</p>
        : null}
    </div>
  )
}
