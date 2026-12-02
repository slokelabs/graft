import type { ReactNode, RefObject } from 'react'
import type { SelectOption } from '@/components/ui/select'
import { Search, X } from 'lucide-react'
import { useRef } from 'react'
import { useTranslations } from 'use-intl'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/misc'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'

type FilterBarProps = {
  children: ReactNode
  /** Right-aligned text such as a result count. */
  trailing?: ReactNode
  className?: string
}

/** One toolbar row of 36px controls. */
export function FilterBar({ children, trailing, className }: FilterBarProps) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      {children}
      {trailing
        ? (
            <div className="ml-auto flex h-9 shrink-0 items-center gap-2 text-data whitespace-nowrap text-faint">
              {trailing}
            </div>
          )
        : null}
    </div>
  )
}

type SearchInputProps = {
  value: string
  onChange: (value: string) => void
  label: string
  inputRef?: RefObject<HTMLInputElement | null>
  className?: string
}

export function SearchInput({ value, onChange, label, inputRef, className }: SearchInputProps) {
  const t = useTranslations('common')
  const ownRef = useRef<HTMLInputElement>(null)
  const ref = inputRef ?? ownRef
  return (
    <div className={cn('relative w-full shrink-0 sm:w-96', className)}>
      <Search
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint"
        aria-hidden
      />
      <Input
        ref={ref}
        type="search"
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        spellCheck={false}
        autoComplete="off"
        className="h-9 pr-10 pl-9"
      />
      {value
        ? (
            <button
              type="button"
              aria-label={t('clearSearch')}
              onClick={() => {
                onChange('')
                ref.current?.focus()
              }}
              className="absolute top-1/2 right-1 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-faint transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          )
        : inputRef
          ? (
              <Kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2" aria-hidden>
                /
              </Kbd>
            )
          : null}
    </div>
  )
}

type FilterSelectProps = {
  label: string
  allLabel: string
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  className?: string
}

const ALL = '__all'

export function FilterSelect({ label, allLabel, value, onChange, options, className }: FilterSelectProps) {
  return (
    <Select
      aria-label={label}
      value={value || ALL}
      onValueChange={next => onChange(next === ALL
        ? ''
        : next)}
      options={[
        { value: ALL, label: allLabel },
        ...options,
      ]}
      className={cn('w-auto min-w-40 shrink-0', value && 'border-border-strong bg-muted font-medium', className)}
    />
  )
}
