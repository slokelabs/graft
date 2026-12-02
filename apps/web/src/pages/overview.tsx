import type { CertificateSummary, HostSummary } from '@graft/contract'
import { Activity, ArrowRight, CalendarRange, LayoutDashboard, ListChecks, TriangleAlert } from 'lucide-react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { PageHeader, Section } from '@/components/graft/layout'
import { useOverview } from '@/components/providers/overview'
import { useApiQuery } from '@/components/providers/refresh'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { AuditTable } from '@/features/audit/audit-table'
import { AttentionList } from '@/features/overview/attention-list'
import { Horizon } from '@/features/overview/horizon'
import { Onboarding } from '@/features/overview/onboarding'
import { QuickActions } from '@/features/overview/quick-actions'
import { CertificateSnapshot, HostSnapshot } from '@/features/overview/snapshots'
import { SummaryStrip } from '@/features/overview/summary-strip'
import { apiRequest } from '@/lib/api-client'
import { useDocumentTitle } from '@/lib/document-title'

export function OverviewPage() {
  const t = useTranslations('overview')
  const nav = useTranslations('nav')
  useDocumentTitle(nav('overview'))
  const overview = useOverview()
  const { onboarding, needsAttention } = overview
  const incomplete = !onboarding.hasCertificate || !onboarding.hasHost
  const certificates = useApiQuery(
    signal => apiRequest<{ certificates: CertificateSummary[] }>('/api/v1/admin/certificates', { signal }),
    [],
  )
  const hosts = useApiQuery(
    signal => apiRequest<{ hosts: HostSummary[] }>('/api/v1/admin/hosts', { signal }),
    [],
  )

  return (
    <div className="flex flex-col gap-7">
      <PageHeader title={t('title')} icon={LayoutDashboard} actions={<QuickActions />} />
      <SummaryStrip counts={overview.counts} nextRenewalAt={overview.nextRenewalAt} />
      {needsAttention.length > 0
        ? (
            <Section id="attention" title={t('attention.title')} icon={TriangleAlert} className="scroll-mt-20">
              <AttentionList items={needsAttention} nextRenewalAt={overview.nextRenewalAt} />
            </Section>
          )
        : null}
      {incomplete
        ? (
            <Section title={t('onboarding.title')} icon={ListChecks}>
              <Onboarding state={onboarding} />
            </Section>
          )
        : null}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <CertificateSnapshot query={certificates} />
        <HostSnapshot query={hosts} />
      </div>
      <Section title={t('horizon.title')} icon={CalendarRange}>
        <Horizon ticks={overview.horizon} />
      </Section>
      <Section
        title={t('activity.title')}
        icon={Activity}
        actions={(
          <Button variant="outline" size="sm" asChild>
            <Link to="/audit">
              {t('activity.open')}
              <ArrowRight aria-hidden />
            </Link>
          </Button>
        )}
      >
        {overview.recentActivity.length > 0
          ? <AuditTable items={overview.recentActivity.slice(0, 10)} />
          : (
              <Card>
                <p className="px-4 py-6 text-center text-data text-muted-foreground">{t('activity.empty')}</p>
              </Card>
            )}
      </Section>
    </div>
  )
}
