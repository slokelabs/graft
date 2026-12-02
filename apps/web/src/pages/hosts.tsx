import type { CertificateSummary, HostDetail, HostSummary, TokenRecord } from '@graft/contract'
import { useParams } from 'react-router'
import { useTranslations } from 'use-intl'
import { TableSkeleton } from '@/components/graft/table-skeleton'
import { useApiQuery } from '@/components/providers/refresh'
import { HostView } from '@/features/hosts/host-view'
import { HostsTable } from '@/features/hosts/hosts-table'
import { NewHostFlow } from '@/features/hosts/new-host-flow'
import { TokensView } from '@/features/hosts/tokens-view'
import { useDocumentTitle } from '@/lib/document-title'
import { useInstallChecksum } from '@/lib/install-checksum'
import { get, QueryView } from './query-view'

export function HostsPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('hosts'))
  const query = useApiQuery(get<{ hosts: HostSummary[] }>('/api/v1/admin/hosts'), [])
  return (
    <QueryView query={query} skeleton={<TableSkeleton />}>
      {({ hosts }) => <HostsTable hosts={hosts} />}
    </QueryView>
  )
}

export function NewHostPage() {
  const t = useTranslations('enroll')
  useDocumentTitle(t('title'))
  const installChecksum = useInstallChecksum()
  const query = useApiQuery(get<{ certificates: CertificateSummary[] }>('/api/v1/admin/certificates'), [])
  return (
    <QueryView query={query}>
      {({ certificates }) => (
        <NewHostFlow certificates={certificates} installChecksum={installChecksum ?? null} />
      )}
    </QueryView>
  )
}

export function TokensPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('tokens'))
  const installChecksum = useInstallChecksum()
  const query = useApiQuery(
    async (signal) => {
      const [{ tokens }, { hosts }] = await Promise.all([
        get<{ tokens: TokenRecord[] }>('/api/v1/admin/tokens')(signal),
        get<{ hosts: HostSummary[] }>('/api/v1/admin/hosts')(signal),
      ])
      return { tokens, hosts }
    },
    [],
  )
  return (
    <QueryView query={query} skeleton={<TableSkeleton />}>
      {({ tokens, hosts }) => (
        <TokensView tokens={tokens} hosts={hosts} installChecksum={installChecksum ?? null} />
      )}
    </QueryView>
  )
}

export function HostDetailPage() {
  const { hostId = '' } = useParams()
  const installChecksum = useInstallChecksum()
  const query = useApiQuery(
    async (signal) => {
      const [{ host }, { hosts }, { certificates }] = await Promise.all([
        get<{ host: HostDetail }>(`/api/v1/admin/hosts/${encodeURIComponent(hostId)}`)(signal),
        get<{ hosts: HostSummary[] }>('/api/v1/admin/hosts')(signal),
        get<{ certificates: CertificateSummary[] }>('/api/v1/admin/certificates')(signal),
      ])
      return { host, hosts, certificates }
    },
    [hostId],
  )
  useDocumentTitle(query.data?.host.name)
  return (
    <QueryView query={query}>
      {({ host, hosts, certificates }) => (
        <HostView
          host={host}
          hosts={hosts}
          certificates={certificates}
          installChecksum={installChecksum ?? null}
        />
      )}
    </QueryView>
  )
}
