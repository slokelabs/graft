import type { CertificateDetail, HostSummary } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Tone } from '@/components/graft/tones'
import {
  Activity,
  Building2,
  Calendar,
  Clock,
  Fingerprint as FingerprintIcon,
  Globe,
  Hash,
  History,
  KeyRound,
  Link2,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Waypoints,
} from 'lucide-react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { Breadcrumb } from '@/components/graft/app-shell'
import { ChainInspector } from '@/components/graft/chain-inspector'
import { Fingerprint } from '@/components/graft/fingerprint'
import { ChallengeBadge, IconBox } from '@/components/graft/graphics'
import { DetailLayout, EmptyState, Section } from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { SanList } from '@/components/graft/san-list'
import { CertificateStatus, EnvironmentTag, ResultBadge } from '@/components/graft/status-badge'
import { Card } from '@/components/ui/card'
import { AuditTable } from '@/features/audit/audit-table'
import { cn } from '@/lib/utils'
import { CertificateActions } from './actions'
import { FailureBanner } from './failure-banner'
import { Lifetime } from './lifetime'
import { CertificateHosts, CertificateVersions } from './tables'

function headerVisual(certificate: CertificateDetail): { icon: LucideIcon, tone: Tone } {
  if (certificate.validity === 'expired' || certificate.operation === 'failed')
    return { icon: ShieldAlert, tone: 'bad' }
  if (certificate.validity === 'expiring')
    return { icon: ShieldAlert, tone: 'warn' }
  if (certificate.validity === 'valid')
    return { icon: ShieldCheck, tone: 'ok' }
  if (certificate.operation === 'pending')
    return { icon: Shield, tone: 'pending' }
  return { icon: Shield, tone: 'neutral' }
}

function PropertyRow({
  icon: Icon,
  label,
  value,
  inline = false,
}: {
  icon: LucideIcon
  label: string
  value: ReactNode
  inline?: boolean
}) {
  return (
    <div
      className={cn(
        'border-b border-border px-4 last:border-b-0',
        inline
          ? 'flex min-h-11 items-center justify-between gap-3 py-2'
          : 'flex flex-col gap-1 py-2.5',
      )}
    >
      <dt className="flex shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap text-faint">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {label}
      </dt>
      <dd className={cn('min-w-0', inline ? 'flex items-center justify-end text-right' : 'break-words')}>
        {value}
      </dd>
    </div>
  )
}

export function CertificateView({
  certificate,
  hosts,
}: {
  certificate: CertificateDetail
  hosts: HostSummary[]
}) {
  const t = useTranslations('certificate')
  const keyType = useTranslations('keyType')
  const version = certificate.activeVersion
  const chain = certificate.activeVersionDetail?.chain ?? []
  const dash = <span className="text-faint">—</span>
  const visual = headerVisual(certificate)

  return (
    <div className="flex flex-col gap-5">
      <Breadcrumb label={certificate.commonName} />
      <header className="mb-1 flex min-h-9 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <IconBox icon={visual.icon} tone={visual.tone} size="lg" className="shadow-xs" />
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h1 className="min-w-0 font-mono text-lg font-semibold [overflow-wrap:anywhere]">
              {certificate.commonName}
            </h1>
            <CertificateStatus validity={certificate.validity} operation={certificate.operation} />
          </div>
        </div>
        <CertificateActions certificate={certificate} hosts={hosts} />
      </header>
      <DetailLayout
        rail={(
          <Card>
            <dl className="flex flex-col">
              {certificate.name !== certificate.commonName
                ? (
                    <PropertyRow
                      icon={Tag}
                      label={t('properties.name')}
                      value={<span className="font-medium">{certificate.name}</span>}
                    />
                  )
                : null}
              <PropertyRow
                icon={Hash}
                label={t('properties.serial')}
                value={<Fingerprint value={version?.serial} head={8} tail={6} />}
              />
              <PropertyRow
                icon={FingerprintIcon}
                label={t('properties.sha256')}
                value={<Fingerprint value={version?.fingerprintSha256} head={8} tail={6} />}
              />
              <PropertyRow
                icon={KeyRound}
                label={t('properties.key')}
                value={<span className="font-data whitespace-nowrap">{keyType(certificate.keyType)}</span>}
                inline
              />
              <PropertyRow
                icon={Building2}
                label={t('properties.issuer')}
                value={(
                  <div className="flex flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <Link to="/providers/issuers" className="font-medium text-link hover:underline">
                        {certificate.issuerName}
                      </Link>
                      <EnvironmentTag environment={certificate.issuerEnvironment} />
                    </span>
                    {version?.issuerCn
                      ? <span className="font-data text-xs text-faint">{version.issuerCn}</span>
                      : null}
                  </div>
                )}
              />
              <PropertyRow
                icon={Globe}
                label={t('properties.challenge')}
                value={<ChallengeBadge type={certificate.challengeType} />}
                inline
              />
              <PropertyRow
                icon={Waypoints}
                label={t('properties.provider')}
                value={certificate.dnsProviderName
                  ? (
                      <Link to="/providers/dns" className="truncate font-medium text-link hover:underline">
                        {certificate.dnsProviderName}
                      </Link>
                    )
                  : dash}
                inline
              />
              <PropertyRow
                icon={RefreshCw}
                label={t('properties.autoRenew')}
                value={(
                  <ResultBadge
                    ok={certificate.autoRenew}
                    tone={certificate.autoRenew ? 'ok' : 'neutral'}
                    label={t(certificate.autoRenew ? 'properties.on' : 'properties.off')}
                  />
                )}
                inline
              />
              <PropertyRow
                icon={Calendar}
                label={t('properties.lifetime')}
                value={(
                  <span className="font-data whitespace-nowrap">
                    {t('properties.days', { count: certificate.validityDays })}
                  </span>
                )}
                inline
              />
              <PropertyRow
                icon={Clock}
                label={t('properties.created')}
                value={<RelativeTime value={certificate.createdAt} className="text-muted-foreground" />}
                inline
              />
              <PropertyRow
                icon={Hash}
                label={t('properties.id')}
                value={<Fingerprint value={certificate.id} head={10} tail={6} />}
              />
            </dl>
          </Card>
        )}
      >
        {certificate.operation === 'failed' && certificate.lastError
          ? (
              <FailureBanner error={certificate.lastError} hasVersion={version !== null} />
            )
          : null}
        <Section title={t('sections.lifetime')} icon={Clock}>
          <Lifetime certificate={certificate} />
        </Section>
        <Section title={t('sections.names')} icon={Globe}>
          <SanList sans={certificate.subjectAltNames} />
        </Section>
        <Section title={t('sections.chain')} icon={Link2}>
          {chain.length > 0
            ? (
                <ChainInspector chain={chain} />
              )
            : (
                <EmptyState graphic="certificates" message={t('chainEmpty')} />
              )}
        </Section>
        <Section title={t('sections.hosts')} icon={Server}>
          <CertificateHosts
            hosts={certificate.hosts}
            versions={certificate.versions}
            allHosts={hosts}
          />
        </Section>
        <Section title={t('sections.versions')} icon={History}>
          <CertificateVersions versions={certificate.versions} />
        </Section>
        <Section title={t('sections.activity')} icon={Activity}>
          <AuditTable
            items={certificate.recentEvents}
            emptyMessage={t('activityEmpty')}
          />
        </Section>
      </DetailLayout>
    </div>
  )
}
