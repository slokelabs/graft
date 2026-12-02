import { useTranslations } from 'use-intl'
import { Skeleton } from '@/components/ui/misc'

/** Placeholder with the same row height as the loaded table. */
export function TableSkeleton({ rows = 8 }: { rows?: number }) {
  const t = useTranslations('common')
  return (
    <div className="flex flex-col gap-4" role="status" aria-label={t('loading')}>
      <Skeleton className="h-9 w-full rounded-md sm:w-96" />
      <div className="overflow-hidden rounded-lg border border-border bg-card shadow-xs">
        <div className="h-10 border-b border-border bg-muted/50" />
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className="flex h-12 items-center gap-4 border-b border-border px-4 last:border-b-0"
          >
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-3 w-56" />
            <Skeleton className="ml-auto h-3 w-32" />
          </div>
        ))}
      </div>
    </div>
  )
}
