import type { Settings } from '@graft/contract'
import { Archive, Cpu } from 'lucide-react'
import { useTranslations } from 'use-intl'
import { PropertyList, Section } from '@/components/graft/layout'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useDuration } from '@/lib/hooks'
import { SettingsForm, useSettingsForm } from './settings-form'

export type SystemInfo = {
  version: string
  masterKeySource: 'env' | 'file'
  dbPath: string
  uptimeSeconds: number
}

export function SystemSettings({ settings, system }: { settings: Settings, system: SystemInfo }) {
  const t = useTranslations('settings.system')
  const duration = useDuration()
  const form = useSettingsForm(
    settings,
    s => ({
      days: String(s.auditRetentionDays),
    }),
    (draft) => {
      const days = Number(draft.days)
      return Number.isInteger(days) && days >= 7 && days <= 3650
        ? { auditRetentionDays: days }
        : null
    },
  )
  const days = Number(form.draft.days)
  const invalid = !(Number.isInteger(days) && days >= 7 && days <= 3650)

  return (
    <div className="flex flex-col gap-6">
      <Section title={t('title')} icon={Cpu}>
        <PropertyList
          items={[
            {
              label: t('version'),
              value: <span className="font-data">{system.version}</span>,
            },
            {
              label: t('masterKey'),
              value: t(`keySource.${system.masterKeySource}`),
            },
            {
              label: t('database'),
              value: <span className="font-data break-all">{system.dbPath}</span>,
            },
            {
              label: t('uptime'),
              value: duration(system.uptimeSeconds * 1000),
            },
          ]}
        />
        <p className="text-muted-foreground">{t('backup')}</p>
      </Section>
      <Section title={t('retention.title')} icon={Archive}>
        <SettingsForm form={form}>
          <Field
            label={t('retention.label')}
            htmlFor="retention"
            hint={t('retention.hint')}
            error={invalid
              ? t('retention.error')
              : undefined}
          >
            <Input
              id="retention"
              type="number"
              min={7}
              max={3650}
              value={form.draft.days}
              aria-invalid={invalid}
              onChange={event => form.set('days', event.target.value)}
              className="max-w-40 font-data"
            />
          </Field>
        </SettingsForm>
      </Section>
    </div>
  )
}
