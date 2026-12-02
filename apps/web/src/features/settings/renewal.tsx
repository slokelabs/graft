import type { Settings } from '@graft/contract'
import { Play, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslations } from 'use-intl'
import { Notice, Section } from '@/components/graft/layout'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { apiRequest } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { SettingsForm, useSettingsForm } from './settings-form'

type Sweep = { checked: number, renewed: number, failed: number }

function RenewalSweep() {
  const t = useTranslations('settings.renewal.sweep')
  const canWrite = useCanWrite()
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [result, setResult] = useState<Sweep | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  return (
    <Section title={t('title')} icon={RefreshCw}>
      <Card className="items-start gap-3 p-4">
        <p className="text-muted-foreground">{t('description')}</p>
        <Button
          variant="outline"
          disabled={pending || !canWrite}
          onClick={() => {
            setResult(null)
            setFailure(null)
            void run(() => apiRequest<Sweep>('/api/v1/admin/renewal/run', { method: 'POST' }), {
              onSuccess: setResult,
              onError: error => setFailure(errorMessage(error)),
            })
          }}
        >
          <Play />
          {t(pending ? 'running' : 'run')}
        </Button>
        {result
          ? (
              <p
                role="status"
                className={result.failed > 0
                  ? 'text-bad'
                  : undefined}
              >
                {t('result', result)}
              </p>
            )
          : null}
        {failure
          ? <Notice tone="bad">{failure}</Notice>
          : null}
      </Card>
    </Section>
  )
}

function within(value: number, min: number, max: number) {
  return Number.isFinite(value) && value >= min && value <= max
}

export function RenewalSettings({ settings }: { settings: Settings }) {
  const t = useTranslations('settings.renewal')
  const form = useSettingsForm(
    settings,
    s => ({
      percent: String(Math.round(s.renewalFraction * 1000) / 10),
      retry: String(s.retryBackoffSeconds),
      checkin: String(s.checkinIntervalSeconds),
    }),
    (draft) => {
      const fraction = Number(draft.percent) / 100
      const retry = Number(draft.retry)
      const checkin = Number(draft.checkin)
      if (!within(fraction, 0.1, 0.5) || !Number.isInteger(retry) || !Number.isInteger(checkin)) {
        return null
      }
      // An untouched percentage keeps the exact stored fraction (such as one third).
      const unchanged
        = draft.percent === String(Math.round(settings.renewalFraction * 1000) / 10)
      return {
        renewalFraction: unchanged ? settings.renewalFraction : fraction,
        retryBackoffSeconds: retry,
        checkinIntervalSeconds: checkin,
      }
    },
  )

  const fields = [
    {
      key: 'percent',
      min: 10,
      max: 50,
      step: 0.1,
    },
    {
      key: 'retry',
      min: 30,
      max: 86400,
      step: 1,
    },
    {
      key: 'checkin',
      min: 30,
      max: 86400,
      step: 1,
    },
  ] as const

  return (
    <div className="flex flex-col gap-6">
      <Section title={t('title')} icon={RefreshCw}>
        <SettingsForm form={form}>
          {fields.map(({ key, ...range }) => {
            const value = Number(form.draft[key])
            const invalid = !within(value, range.min, range.max)
            return (
              <Field
                key={key}
                label={t(`${key}.label`)}
                htmlFor={key}
                hint={t(`${key}.hint`)}
                error={invalid
                  ? t('range', { min: range.min, max: range.max })
                  : undefined}
              >
                <Input
                  id={key}
                  type="number"
                  {...range}
                  value={form.draft[key]}
                  aria-invalid={invalid}
                  onChange={event => form.set(key, event.target.value)}
                  className="max-w-40 font-data"
                />
              </Field>
            )
          })}
        </SettingsForm>
      </Section>
      <RenewalSweep />
    </div>
  )
}
