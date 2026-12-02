import { certificateCoversHostname, hasWildcardSan } from '@graft/contract'
import { CircleCheck, CircleX, Globe } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { useTranslations } from 'use-intl'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/misc'
import { apexOf, normalizeSan } from '@/lib/san'
import { CopyButton } from './copy-button'

export function SanList({ sans }: { sans: string[] }) {
  const t = useTranslations('san')
  const id = useId()
  const [query, setQuery] = useState('')
  const groups = useMemo(() => {
    const byApex = new Map<string, string[]>()
    for (const san of [...sans].sort()) {
      const apex = apexOf(san)
      byApex.set(apex, [
        ...(byApex.get(apex) ?? []),
        san,
      ])
    }
    return [
      ...byApex.entries(),
    ]
  }, [sans])

  const hostname = normalizeSan(query)
  const result = hostname
    ? certificateCoversHostname(sans, hostname)
    : null

  return (
    <div className="rounded-lg border border-border bg-card shadow-xs">
      <ul>
        {groups.map(([apex, names]) => (
          <li key={apex} className="border-b border-border px-4 py-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-faint">
              <Globe className="size-3.5 shrink-0" aria-hidden />
              {apex}
            </p>
            <ul>
              {names.map(name => (
                <li key={name} className="flex min-h-8 items-center gap-2">
                  <span className="min-w-0 font-data break-all">{name}</span>
                  {name.startsWith('*.')
                    ? <Badge>{t('wildcard')}</Badge>
                    : null}
                  <CopyButton value={name} />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-2 p-4">
        <label htmlFor={id} className="font-medium">
          {t('tester')}
        </label>
        <Input
          id={id}
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t('placeholder')}
          spellCheck={false}
          autoComplete="off"
          className="max-w-sm font-data"
        />
        <p aria-live="polite" className={result ? 'flex items-start gap-1.5' : 'sr-only'}>
          {result
            ? (
                result.matched
                  ? (
                      <>
                        <CircleCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
                        <span>{t('covered', { hostname, san: result.matchedBy ?? '' })}</span>
                      </>
                    )
                  : (
                      <>
                        <CircleX className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden />
                        <span>{t('notCovered', { hostname })}</span>
                      </>
                    )
              )
            : null}
        </p>
        {hasWildcardSan(sans)
          ? <p className="text-muted-foreground">{t('wildcardRule')}</p>
          : null}
      </div>
    </div>
  )
}
