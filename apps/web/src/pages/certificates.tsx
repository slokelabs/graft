import type { CertificateDetail, CertificateSummary, DnsProvider, HostSummary, Issuer } from '@graft/contract'
import { useParams } from 'react-router'
import { useTranslations } from 'use-intl'
import { TableSkeleton } from '@/components/graft/table-skeleton'
import { useApiQuery } from '@/components/providers/refresh'
import { CertificatesTable } from '@/features/certificates/certificates-table'
import { CertificateView } from '@/features/certificates/detail/certificate-view'
import { RequestForm } from '@/features/certificates/request-form'
import { useDocumentTitle } from '@/lib/document-title'
import { get, QueryView } from './query-view'

export function CertificatesPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('certificates'))
  const query = useApiQuery(get<{ certificates: CertificateSummary[] }>('/api/v1/admin/certificates'), [])
  return (
    <QueryView query={query} skeleton={<TableSkeleton />}>
      {({ certificates }) => <CertificatesTable certificates={certificates} />}
    </QueryView>
  )
}

export function NewCertificatePage() {
  const t = useTranslations('request')
  useDocumentTitle(t('title'))
  const query = useApiQuery(
    async (signal) => {
      const [{ issuers }, { providers }, { hosts }] = await Promise.all([
        get<{ issuers: Issuer[] }>('/api/v1/admin/issuers')(signal),
        get<{ providers: DnsProvider[] }>('/api/v1/admin/dns-providers')(signal),
        get<{ hosts: HostSummary[] }>('/api/v1/admin/hosts')(signal),
      ])
      return { issuers, providers, hosts }
    },
    [],
  )
  return (
    <QueryView query={query}>
      {({ issuers, providers, hosts }) => (
        <RequestForm issuers={issuers} providers={providers} hosts={hosts} />
      )}
    </QueryView>
  )
}

export function CertificateDetailPage() {
  const { certId = '' } = useParams()
  const query = useApiQuery(
    async (signal) => {
      const [{ certificate }, { hosts }] = await Promise.all([
        get<{ certificate: CertificateDetail }>(
          `/api/v1/admin/certificates/${encodeURIComponent(certId)}`,
        )(signal),
        get<{ hosts: HostSummary[] }>('/api/v1/admin/hosts')(signal),
      ])
      return { certificate, hosts }
    },
    [certId],
  )
  useDocumentTitle(query.data?.certificate.commonName)
  return (
    <QueryView query={query}>
      {({ certificate, hosts }) => <CertificateView certificate={certificate} hosts={hosts} />}
    </QueryView>
  )
}
