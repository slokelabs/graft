import type { Settings, TokenRecord } from '@graft/contract'
import type { SystemInfo } from '@/features/settings/system'
import { Settings as SettingsIcon } from 'lucide-react'
import { Outlet } from 'react-router'
import { useTranslations } from 'use-intl'
import { PageHeader } from '@/components/graft/layout'
import { useOverview } from '@/components/providers/overview'
import { useApiQuery } from '@/components/providers/refresh'
import { AccessSettings } from '@/features/settings/access'
import { GeneralSettings } from '@/features/settings/general'
import { NotificationSettings } from '@/features/settings/notifications'
import { RenewalSettings } from '@/features/settings/renewal'
import { SettingsNav } from '@/features/settings/settings-nav'
import { SystemSettings } from '@/features/settings/system'
import { useDocumentTitle } from '@/lib/document-title'
import { get, QueryView } from './query-view'

export function SettingsLayout() {
  const t = useTranslations('nav')
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t('settings')} icon={SettingsIcon} />
      <div className="grid items-start gap-6 md:grid-cols-[210px_minmax(0,44rem)] md:gap-8">
        <div className="md:sticky md:top-20">
          <SettingsNav />
        </div>
        <div className="min-w-0">
          <Outlet />
        </div>
      </div>
    </div>
  )
}

function useSettings() {
  return useApiQuery(get<{ settings: Settings, system: SystemInfo }>('/api/v1/admin/settings'), [])
}

export function GeneralSettingsPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('segments.general'))
  return (
    <QueryView query={useSettings()}>
      {({ settings }) => <GeneralSettings settings={settings} />}
    </QueryView>
  )
}

export function RenewalSettingsPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('segments.renewal'))
  return (
    <QueryView query={useSettings()}>
      {({ settings }) => <RenewalSettings settings={settings} />}
    </QueryView>
  )
}

export function NotificationSettingsPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('segments.notifications'))
  return (
    <QueryView query={useSettings()}>
      {({ settings }) => <NotificationSettings settings={settings} />}
    </QueryView>
  )
}

export function SystemSettingsPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('segments.system'))
  return (
    <QueryView query={useSettings()}>
      {({ settings, system }) => <SystemSettings settings={settings} system={system} />}
    </QueryView>
  )
}

export function AccessSettingsPage() {
  const t = useTranslations('nav')
  useDocumentTitle(t('segments.access'))
  const { now } = useOverview()
  const query = useApiQuery(get<{ tokens: TokenRecord[] }>('/api/v1/admin/tokens?type=api'), [])
  return (
    <QueryView query={query}>
      {({ tokens }) => {
        const active = tokens.filter(
          token =>
            token.type === 'api'
            && token.revokedAt === null
            && (token.expiresAt === null || token.expiresAt > now),
        )
        return <AccessSettings activeApiTokens={active.length} />
      }}
    </QueryView>
  )
}
