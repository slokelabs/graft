import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

import { fieldClass } from './field-styles'

/** 36px by default; pass `className="h-8"` next to `sm` buttons. */
export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(fieldClass, 'h-9', className)} {...props} />
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea className={cn(fieldClass, 'min-h-18 py-2', className)} {...props} />
}
