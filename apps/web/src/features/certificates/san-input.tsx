import { X } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslations } from 'use-intl'
import { splitSans, validateSan } from '@/lib/san'
import { cn } from '@/lib/utils'

type SanInputProps = {
  id: string
  value: string[]
  onChange: (sans: string[]) => void
  /** Local CAs accept IP addresses and single-label names. */
  local: boolean
  invalid?: boolean
}

export function SanInput({ id, value, onChange, local, invalid }: SanInputProps) {
  const t = useTranslations('request.names')
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const commit = (text: string) => {
    const next = splitSans(text)
    if (next.length > 0) {
      onChange([
        ...new Set([
          ...value,
          ...next,
        ]),
      ])
    }
    setDraft('')
  }

  const remove = (san: string) => {
    onChange(value.filter(item => item !== san))
    inputRef.current?.focus()
  }

  const problems = value.flatMap((san) => {
    const problem = validateSan(san, local)
    return problem
      ? [
          { san, problem },
        ]
      : []
  })

  return (
    <div className="flex flex-col gap-1">
      <div
        onClick={() => inputRef.current?.focus()}
        className={cn(
          'flex min-h-9 cursor-text flex-wrap items-center gap-1 rounded-md border border-border bg-card p-1 transition-[border-color,outline-color] hover:border-control focus-within:border-ring focus-within:outline-2 focus-within:outline-ring/30',
          (invalid || problems.length > 0) && 'border-bad',
        )}
      >
        <ul className="contents">
          {value.map((san, index) => {
            const problem = validateSan(san, local)
            return (
              <li
                key={san}
                className={cn(
                  'inline-flex h-6 max-w-full items-center gap-1 rounded-sm border pr-0.5 pl-1.5 font-data',
                  problem ? 'border-bad text-bad' : 'border-border bg-muted',
                )}
              >
                <span
                  className="truncate"
                  title={problem
                    ? t(`problems.${problem}`)
                    : san}
                >
                  {san}
                </span>
                {index === 0
                  ? <span className="font-sans text-xs text-faint">{t('primary')}</span>
                  : null}
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    remove(san)
                  }}
                  aria-label={t('remove', { name: san })}
                  className="rounded-sm p-0.5 hover:bg-card"
                >
                  <X className="size-3" />
                </button>
              </li>
            )
          })}
        </ul>
        <input
          ref={inputRef}
          id={id}
          value={draft}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="none"
          placeholder={value.length === 0
            ? t('placeholder')
            : ''}
          aria-invalid={invalid || problems.length > 0}
          onChange={event => setDraft(event.target.value)}
          onBlur={() => commit(draft)}
          onPaste={(event) => {
            event.preventDefault()
            commit(`${draft}${event.clipboardData.getData('text')}`)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing)
              return
            if ([' ', ',', ';'].includes(event.key) || (event.key === 'Enter' && draft.trim())) {
              event.preventDefault()
              commit(draft)
            }
            else if (event.key === 'Backspace' && !draft) {
              onChange(value.slice(0, -1))
            }
          }}
          className="h-6 min-w-48 flex-1 bg-transparent px-1 font-data outline-none"
        />
      </div>
      {problems.length > 0
        ? (
            <ul role="alert" className="text-bad">
              {problems.map(({ san, problem }) => (
                <li key={san}>
                  <span className="font-data break-all">{san}</span>
                  {' '}
                  <span>
                    —
                    {t(`problems.${problem}`)}
                  </span>
                </li>
              ))}
            </ul>
          )
        : null}
    </div>
  )
}
