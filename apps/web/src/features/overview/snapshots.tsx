import type { CertificateSummary, HostSummary, HostSyncState } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ApiQuery } from '@/components/providers/refresh'
import { ArrowRight, Plus, RotateCw, Server, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { ChallengeBadge, IconBox } from '@/components/graft/graphics'
import { Section } from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { CertificateRowStatus, SyncBadge } from '@/components/graft/status-badge'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/misc'

const LIMIT = 5

/** Attention first, then the most recent check-in. Hosts that have never checked in stay last. */
const hostRank: Record<HostSyncState, number> = {
  apply_failed: 0,
  behind: 1,
  silent: 2,
  never_seen: 3,
  in_sync: 4,
}

function compareNullable(a: number | null, b: number | null, direction: 'asc' | 'desc'): number {
  if (a === b)
    return 0
  if (a === null)
    return 1
  if (b === null)
    return -1
  return direction === 'asc'
    ? a - b
    : b - a
}

function soonestCertificates(certificates: CertificateSummary[]): CertificateSummary[] {
  return [...certificates]
    .sort((a, b) => compareNullable(
      a.activeVersion?.notAfter ?? null,
      b.activeVersion?.notAfter ?? null,
      'asc',
    ))
    .slice(0, LIMIT)
}

function attentionHosts(hosts: HostSummary[]): HostSummary[] {
  return [...hosts]
    .sort((a, b) =>
      hostRank[a.syncState] - hostRank[b.syncState]
      || compareNullable(a.lastSeenAt, b.lastSeenAt, 'desc'),
    )
    .slice(0, LIMIT)
}

function SnapshotSkeleton({ label }: { label: string }) {
  return (
    <Card role="status" aria-label={label} className="overflow-hidden">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="flex h-14 items-center gap-3 border-b border-border px-4 last:border-b-0">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3 w-36" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="h-3 w-14" />
        </div>
      ))}
    </Card>
  )
}

function SnapshotEmpty({
  icon,
  message,
  action,
}: {
  icon: LucideIcon
  message: string
  action?: ReactNode
}) {
  return (
    <Card className="items-center justify-center gap-3 px-6 py-8 text-center">
      <IconBox icon={icon} tone="neutral" />
      <p className="text-data text-muted-foreground">{message}</p>
      {action}
    </Card>
  )
}

function SnapshotRow({
  to,
  title,
  meta,
  aside,
}: {
  to: string
  title: string
  meta: ReactNode
  aside: ReactNode
}) {
  return (
    <li className="border-b border-border last:border-b-0">
      <Link
        to={to}
        className="flex flex-col gap-1.5 px-4 py-2.5 transition-colors hover:bg-muted/50"
      >
        <span className="flex min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate font-data font-medium">{title}</span>
          {aside}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-2">{meta}</span>
      </Link>
    </li>
  )
}

type FrameProps = {
  title: string
  icon: LucideIcon
  to: string
  viewAll: string
  loading: boolean
  error: boolean
  empty: boolean
  unavailable: string
  onRetry: () => void
  emptyState: { icon: LucideIcon, message: string, action?: ReactNode }
  children: ReactNode
}

function SnapshotFrame({
  title,
  icon,
  to,
  viewAll,
  loading,
  error,
  empty,
  unavailable,
  onRetry,
  emptyState,
  children,
}: FrameProps) {
  const common = useTranslations('common')
  const problem = useTranslations('problem')

  let body: ReactNode
  if (loading) {
    body = <SnapshotSkeleton label={common('loading')} />
  }
  else if (error) {
    body = (
      <Card className="flex-row items-center justify-between gap-3 px-4 py-3">
        <p className="min-w-0 text-data text-muted-foreground">{unavailable}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RotateCw aria-hidden />
          {problem('retry')}
        </Button>
      </Card>
    )
  }
  else if (empty) {
    body = <SnapshotEmpty {...emptyState} />
  }
  else {
    body = (
      <Card className="overflow-hidden">
        <ul>{children}</ul>
      </Card>
    )
  }

  return (
    <Section
      title={title}
      icon={icon}
      actions={(
        <Button variant="outline" size="sm" asChild>
          <Link to={to}>
            {viewAll}
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      )}
    >
      {body}
    </Section>
  )
}

function listState<T>(query: ApiQuery<T>, items: readonly unknown[] | null): {
  loading: boolean
  error: boolean
  empty: boolean
} {
  if (items === null) {
    return {
      loading: query.loading,
      error: query.error != null,
      empty: false,
    }
  }
  return {
    loading: false,
    error: false,
    empty: items.length === 0,
  }
}

/** Up to five certificates, soonest expiry first. */
export function CertificateSnapshot({
  query,
}: {
  query: ApiQuery<{ certificates: CertificateSummary[] }>
}) {
  const t = useTranslations('overview.certificates')
  const canWrite = useCanWrite()
  const certificates = query.data
    ? (query.data.certificates ?? [])
    : null
  const rows = certificates
    ? soonestCertificates(certificates)
    : []
  const state = listState(query, certificates)

  return (
    <SnapshotFrame
      title={t('title')}
      icon={ShieldCheck}
      to="/certificates"
      viewAll={t('viewAll')}
      unavailable={t('unavailable')}
      onRetry={query.reload}
      emptyState={{
        icon: ShieldCheck,
        message: t('empty'),
        action: canWrite
          ? (
              <Button variant="outline" size="sm" asChild>
                <Link to="/certificates/new">
                  <Plus aria-hidden />
                  {t('request')}
                </Link>
              </Button>
            )
          : undefined,
      }}
      {...state}
    >
      {rows.map(certificate => (
        <SnapshotRow
          key={certificate.id}
          to={`/certificates/${certificate.id}`}
          title={certificate.commonName}
          aside={(
            <RelativeTime
              value={certificate.activeVersion?.notAfter}
              className="shrink-0 text-data text-muted-foreground"
            />
          )}
          meta={(
            <>
              <ChallengeBadge type={certificate.challengeType} />
              <CertificateRowStatus validity={certificate.validity} operation={certificate.operation} />
            </>
          )}
        />
      ))}
    </SnapshotFrame>
  )
}

/** Up to five hosts, problems first, then the latest check-in. */
export function HostSnapshot({
  query,
}: {
  query: ApiQuery<{ hosts: HostSummary[] }>
}) {
  const t = useTranslations('overview.hosts')
  const canWrite = useCanWrite()
  const hosts = query.data
    ? (query.data.hosts ?? [])
    : null
  const rows = hosts
    ? attentionHosts(hosts)
    : []
  const state = listState(query, hosts)

  return (
    <SnapshotFrame
      title={t('title')}
      icon={Server}
      to="/hosts"
      viewAll={t('viewAll')}
      unavailable={t('unavailable')}
      onRetry={query.reload}
      emptyState={{
        icon: Server,
        message: t('empty'),
        action: canWrite
          ? (
              <Button variant="outline" size="sm" asChild>
                <Link to="/hosts/new">
                  <Plus aria-hidden />
                  {t('add')}
                </Link>
              </Button>
            )
          : undefined,
      }}
      {...state}
    >
      {rows.map(host => (
        <SnapshotRow
          key={host.id}
          to={`/hosts/${host.id}`}
          title={host.name}
          aside={(
            <RelativeTime
              value={host.lastSeenAt}
              className="shrink-0 text-data text-muted-foreground"
            />
          )}
          meta={(
            <>
              <SyncBadge state={host.syncState} />
              <span className="text-data whitespace-nowrap text-muted-foreground">
                {t('granted', { count: host.grantedCertCount })}
              </span>
            </>
          )}
        />
      ))}
    </SnapshotFrame>
  )
}
