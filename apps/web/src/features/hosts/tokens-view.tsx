import type { HostSummary, TokenRecord } from '@graft/contract'
import { TokenTypeSchema } from '@graft/contract'
import { KeyRound, Plus } from 'lucide-react'
import { useState } from 'react'
import { useTranslations } from 'use-intl'
import { FilterBar, FilterSelect } from '@/components/graft/filter-bar'
import { PageHeader } from '@/components/graft/layout'
import { SectionTabs } from '@/components/graft/section-tabs'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { useUrlFilters } from '@/lib/url-state'
import { TokensPanel } from './tokens-panel'

const filterKeys = ['type', 'host'] as const

export function TokensView({
  tokens,
  hosts,
  installChecksum,
}: {
  tokens: TokenRecord[]
  hosts: HostSummary[]
  installChecksum: string | null
}) {
  const t = useTranslations('tokens')
  const type = useTranslations('tokenType')
  const canWrite = useCanWrite()
  const [creating, setCreating] = useState(false)
  const { values, set } = useUrlFilters(filterKeys)
  const filtered = tokens.filter(
    token =>
      (!values.type || token.type === values.type)
      && (!values.host || token.hostId === values.host),
  )
  const defaultType = TokenTypeSchema.safeParse(values.type)

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t('title')}
        icon={KeyRound}
        actions={canWrite
          ? (
              <Button onClick={() => setCreating(true)}>
                <Plus />
                {t('create')}
              </Button>
            )
          : null}
      />
      <SectionTabs group="hosts" />
      <TokensPanel
        tokens={filtered}
        hosts={hosts}
        installChecksum={installChecksum}
        defaultType={defaultType.success ? defaultType.data : undefined}
        creating={creating}
        onCreatingChange={setCreating}
        toolbar={(
          <FilterBar>
            <FilterSelect
              label={t('columns.type')}
              allLabel={t('allTypes')}
              value={values.type}
              onChange={value => set('type', value)}
              options={TokenTypeSchema.options.map(value => ({
                value,
                label: type(value),
              }))}
            />
            <FilterSelect
              label={t('columns.host')}
              allLabel={t('allHosts')}
              value={values.host}
              onChange={value => set('host', value)}
              options={hosts.map(host => ({ value: host.id, label: host.name }))}
            />
          </FilterBar>
        )}
      />
    </div>
  )
}
