import type { CertificateLastError } from '@graft/contract'
import { Clock, OctagonX, RefreshCw } from 'lucide-react'
import { useTranslations } from 'use-intl'
import { IconBox } from '@/components/graft/graphics'
import { RelativeTime } from '@/components/graft/relative-time'

/** Plain-language cause first; the raw ACME problem document stays behind a disclosure. */
export function FailureBanner({
  error,
  hasVersion,
}: {
  error: CertificateLastError
  hasVersion: boolean
}) {
  const t = useTranslations('certificate.failure')
  const type = error.acmeType?.split(':').pop() ?? error.code ?? ''
  const key = `cause.${type}` as Parameters<typeof t.has>[0]
  const cause = t.has(key)
    ? t(key as 'title')
    : null

  const raw = [
    ['type', error.acmeType],
    ['detail', error.acmeDetail],
    ['code', error.code],
    ['message', error.message],
  ].filter((entry): entry is [string, string] => Boolean(entry[1]))

  return (
    <div role="alert" className="overflow-hidden rounded-lg border border-bad/40 bg-card shadow-xs">
      <div className="flex items-start gap-3 p-4">
        <IconBox icon={OctagonX} tone="bad" size="md" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <p className="font-semibold text-bad">{t(hasVersion ? 'title' : 'issueTitle')}</p>
          <p className="break-words text-foreground">{cause ?? error.message}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <RefreshCw className="size-3.5 shrink-0 text-faint" aria-hidden />
              {t('attempts', { count: error.attempts })}
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Clock className="size-3.5 shrink-0 text-faint" aria-hidden />
              {t('occurred')}
              {' '}
              <RelativeTime value={error.occurredAt} />
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Clock className="size-3.5 shrink-0 text-faint" aria-hidden />
              {error.nextRetryAt
                ? (
                    <>
                      {t('nextRetry')}
                      {' '}
                      <RelativeTime value={error.nextRetryAt} />
                    </>
                  )
                : (
                    t('noRetry')
                  )}
            </span>
          </div>
        </div>
      </div>
      <details className="border-t border-border">
        <summary className="cursor-pointer px-4 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40">
          {t('raw')}
        </summary>
        <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 bg-muted/60 px-4 py-3">
          {raw.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="font-data text-faint">{label}</dt>
              <dd className="font-data break-words whitespace-pre-wrap">{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  )
}
