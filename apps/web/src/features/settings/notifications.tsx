import type { Settings } from '@graft/contract'
import { Bell, Send } from 'lucide-react'
import { useState } from 'react'
import { useTranslations } from 'use-intl'
import { Notice, Section } from '@/components/graft/layout'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { apiRequest } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { SettingsForm, useSettingsForm } from './settings-form'

const knownEvents = [
  'certificate.issued',
  'certificate.renewed',
  'certificate.renew_failed',
  'certificate.expiring',
  'certificate.revoked',
  'host.apply_failed',
  'host.silent',
]

type TestResult = { ok: boolean, status?: number, error?: string }

export function NotificationSettings({ settings }: { settings: Settings }) {
  const t = useTranslations('settings.notifications')
  const canWrite = useCanWrite()
  const errorMessage = useErrorMessage()
  const test = useAction()
  const [result, setResult] = useState<TestResult | null>(null)
  const form = useSettingsForm(
    settings,
    s => ({
      webhookUrl: s.webhookUrl ?? '',
      webhookEvents: [...s.webhookEvents].sort(),
    }),
    (draft) => {
      const url = draft.webhookUrl.trim()
      if (url && !(URL.canParse(url) && /^https?:\/\//.test(url)))
        return null
      return { webhookUrl: url || null, webhookEvents: draft.webhookEvents }
    },
  )
  // Events configured elsewhere stay visible so saving never drops them silently.
  const events = [
    ...new Set([
      ...knownEvents,
      ...settings.webhookEvents,
    ]),
  ]

  const sendTest = () => {
    setResult(null)
    void test.run(
      () => apiRequest<TestResult>('/api/v1/admin/settings/test-webhook', { method: 'POST' }),
      {
        refresh: false,
        onSuccess: setResult,
        onError: error => setResult({
          ok: false,
          error: errorMessage(error),
        }),
      },
    )
  }

  return (
    <Section title={t('title')} icon={Bell}>
      <SettingsForm form={form}>
        <Field label={t('url')} htmlFor="webhookUrl" hint={t('urlHint')}>
          <Input
            id="webhookUrl"
            type="url"
            value={form.draft.webhookUrl}
            spellCheck={false}
            placeholder={t('urlPlaceholder')}
            onChange={event => form.set('webhookUrl', event.target.value)}
            className="font-data"
          />
        </Field>
        <div className="flex flex-col gap-1">
          <p id="webhook-events" className="font-medium">
            {t('events')}
          </p>
          <ul aria-labelledby="webhook-events" className="flex flex-col">
            {events.map((event) => {
              const key = `event.${event.replace('.', '_')}` as Parameters<typeof t.has>[0]
              return (
                <li key={event}>
                  <label className="flex min-h-7 cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={form.draft.webhookEvents.includes(event)}
                      onCheckedChange={checked =>
                        form.set(
                          'webhookEvents',
                          checked === true
                            ? [...form.draft.webhookEvents, event].sort()
                            : form.draft.webhookEvents.filter(item => item !== event),
                        )}
                    />
                    <span className="font-data">{event}</span>
                    {t.has(key)
                      ? (
                          <span className="text-muted-foreground">{t(key as 'title')}</span>
                        )
                      : null}
                  </label>
                </li>
              )
            })}
          </ul>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            disabled={test.pending || !canWrite || !settings.webhookUrl || form.dirty}
            onClick={sendTest}
          >
            <Send />
            {t('test')}
          </Button>
          {form.dirty
            ? (
                <span className="text-muted-foreground">{t('saveFirst')}</span>
              )
            : !settings.webhookUrl
                ? (
                    <span className="text-muted-foreground">{t('noUrl')}</span>
                  )
                : null}
        </div>
        {result
          ? (
              <Notice tone={result.ok ? 'neutral' : 'bad'}>
                {result.ok
                  ? t('testOk', { status: result.status ?? 200 })
                  : t('testFailed', {
                      detail: result.error ?? (result.status
                        ? `HTTP ${result.status}`
                        : ''),
                    })}
              </Notice>
            )
          : null}
      </SettingsForm>
    </Section>
  )
}
