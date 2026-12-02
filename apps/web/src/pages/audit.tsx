import type { AuditLog } from '@graft/contract'
import { useMemo } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslations } from 'use-intl'
import { TableSkeleton } from '@/components/graft/table-skeleton'
import { useApiQuery } from '@/components/providers/refresh'
import { AuditView } from '@/features/audit/audit-view'
import { AUDIT_PAGE_SIZE, auditQuery, parseAuditFilters } from '@/features/audit/filters'
import { useDocumentTitle } from '@/lib/document-title'
import { get, QueryView } from './query-view'

type Page = { items: AuditLog[], nextCursor: string | null }

export function AuditPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('audit'))
  const [params] = useSearchParams()
  const filters = useMemo(
    () => parseAuditFilters(Object.fromEntries(params)),
    [params],
  )
  const key = JSON.stringify(filters)
  const query = useApiQuery(
    async (signal) => {
      const page = await get<Page>(
        `/api/v1/admin/audit${auditQuery(filters, {
          limit: String(AUDIT_PAGE_SIZE),
        })}`,
      )(signal)
      return { key, page }
    },
    [key],
  )
  // Never show rows loaded for different filters while the new query is in flight.
  const current = query.data?.key === key
    ? query
    : { ...query, data: undefined }
  return (
    <QueryView query={current} skeleton={<TableSkeleton />}>
      {({ page }) => (
        // Remount when filters change so loaded pages never mix between queries.
        <AuditView key={key} filters={filters} initial={page} />
      )}
    </QueryView>
  )
}
