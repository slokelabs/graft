import type { CertificateSummary, DnsProvider, Issuer } from '@graft/contract'
import { useTranslations } from 'use-intl'
import { TableSkeleton } from '@/components/graft/table-skeleton'
import { useApiQuery } from '@/components/providers/refresh'
import { DnsView } from '@/features/providers/dns-view'
import { IssuersView } from '@/features/providers/issuers-view'
import { useDocumentTitle } from '@/lib/document-title'
import { get, QueryView } from './query-view'

export function IssuersPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('issuers'))
  const query = useApiQuery(
    async (signal) => {
      const [{ issuers }, { certificates }] = await Promise.all([
        get<{ issuers: Issuer[] }>('/api/v1/admin/issuers')(signal),
        get<{ certificates: CertificateSummary[] }>('/api/v1/admin/certificates')(signal),
      ])
      return { issuers, certificates }
    },
    [],
  )
  return (
    <QueryView query={query} skeleton={<TableSkeleton />}>
      {({ issuers, certificates }) => <IssuersView issuers={issuers} certificates={certificates} />}
    </QueryView>
  )
}

export function DnsPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('dns'))
  const query = useApiQuery(
    async (signal) => {
      const [{ providers }, { certificates }] = await Promise.all([
        get<{ providers: DnsProvider[] }>('/api/v1/admin/dns-providers')(signal),
        get<{ certificates: CertificateSummary[] }>('/api/v1/admin/certificates')(signal),
      ])
      return { providers, certificates }
    },
    [],
  )
  return (
    <QueryView query={query} skeleton={<TableSkeleton />}>
      {({ providers, certificates }) => <DnsView providers={providers} certificates={certificates} />}
    </QueryView>
  )
}
