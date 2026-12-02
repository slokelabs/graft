import type { ReactNode } from 'react'
import * as SelectPrimitive from '@radix-ui/react-select'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fieldClass } from './field-styles'

export type SelectOption = {
  value: string
  label: ReactNode
  disabled?: boolean
}

type SelectProps = {
  'value': string
  'onValueChange': (value: string) => void
  'options': SelectOption[]
  'placeholder'?: string
  'disabled'?: boolean
  'size'?: 'default' | 'sm'
  'id'?: string
  'className'?: string
  'aria-label'?: string
  'aria-invalid'?: boolean
}

export function Select({
  value,
  onValueChange,
  options,
  placeholder,
  disabled,
  size = 'default',
  className,
  ...trigger
}: SelectProps) {
  return (
    <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectPrimitive.Trigger
        className={cn(
          fieldClass,
          'inline-flex items-center justify-between gap-2 whitespace-nowrap pr-2.5 text-left data-[placeholder]:text-faint data-[state=open]:border-border-strong',
          size === 'sm'
            ? 'h-8'
            : 'h-9',
          className,
        )}
        {...trigger}
      >
        <span className="min-w-0 truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon className="flex shrink-0">
          <ChevronDown className="size-3.5 text-faint" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          className="z-50 max-h-72 min-w-(--radix-select-trigger-width) overflow-hidden rounded-lg border border-border bg-popover shadow-lg"
        >
          <SelectPrimitive.Viewport className="p-1">
            {options.map(option => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="relative flex min-h-8 cursor-pointer select-none items-center rounded-md py-1.5 pr-8 pl-2.5 outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-muted"
              >
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="absolute right-2.5 flex">
                  <Check className="size-3.5" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
