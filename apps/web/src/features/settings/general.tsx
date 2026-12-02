import type { Settings } from '@graft/contract'
import type { Theme } from '@/lib/theme'
import { Globe, Monitor } from 'lucide-react'
import { useState } from 'react'
import { useLocale, useTranslations } from 'use-intl'
import { Notice, Section } from '@/components/graft/layout'
import { useSetLocale } from '@/components/providers/intl'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { isLocale, localeNames, locales } from '@/i18n/config'
import { isTheme, THEME_COOKIE_NAME, themes } from '@/lib/theme'
import { SettingsForm, useSettingsForm } from './settings-form'

const ONE_YEAR = 365 * 86_400

function writeCookie(name: string, value: string) {
  const secure = window.location.protocol === 'https:'
    ? '; Secure'
    : ''
  document.cookie = `${name}=${value}; Path=/; Max-Age=${ONE_YEAR}; SameSite=Lax${secure}`
}

/** Browser preferences: applied immediately and stored in cookies. */
function Preferences() {
  const t = useTranslations('settings.general')
  const locale = useLocale()
  const setLocale = useSetLocale()
  const [theme, setTheme] = useState<Theme>(() => {
    const current = document.documentElement.dataset.theme
    return isTheme(current)
      ? current
      : 'system'
  })

  return (
    <Section title={t('preferences')} icon={Monitor}>
      <Card className="gap-5 p-5">
        <Field label={t('language')} htmlFor="locale">
          <Select
            id="locale"
            value={locale}
            onValueChange={(value) => {
              if (isLocale(value))
                setLocale(value)
            }}
            options={locales.map(value => ({ value, label: localeNames[value] }))}
            className="max-w-xs"
          />
        </Field>
        <Field label={t('theme')} htmlFor="theme" hint={t('preferencesHint')}>
          <Select
            id="theme"
            value={theme}
            onValueChange={(value) => {
              if (!isTheme(value))
                return
              writeCookie(THEME_COOKIE_NAME, value)
              document.documentElement.dataset.theme = value
              setTheme(value)
            }}
            options={themes.map(value => ({
              value,
              label: t(`themes.${value}`),
            }))}
            className="max-w-xs"
          />
        </Field>
      </Card>
    </Section>
  )
}

export function GeneralSettings({ settings }: { settings: Settings }) {
  const t = useTranslations('settings.general')
  const form = useSettingsForm(
    settings,
    s => ({ publicUrl: s.publicUrl }),
    draft =>
      URL.canParse(draft.publicUrl) && /^https?:\/\//.test(draft.publicUrl)
        ? {
            publicUrl: draft.publicUrl.replace(/\/+$/, ''),
          }
        : null,
  )
  const [origin] = useState<string | null>(() => window.location.origin)

  const mismatch
    = origin !== null
      && URL.canParse(form.draft.publicUrl)
      && new URL(form.draft.publicUrl).origin !== origin

  return (
    <div className="flex flex-col gap-7">
      <Section title={t('instance')} icon={Globe}>
        <SettingsForm form={form}>
          <Field label={t('publicUrl')} htmlFor="publicUrl" hint={t('publicUrlHint')}>
            <Input
              id="publicUrl"
              type="url"
              value={form.draft.publicUrl}
              spellCheck={false}
              onChange={event => form.set('publicUrl', event.target.value)}
              className="font-data"
            />
          </Field>
          {mismatch
            ? <Notice tone="warn">{t('mismatch', { origin: origin ?? '' })}</Notice>
            : null}
        </SettingsForm>
      </Section>
      <Preferences />
    </div>
  )
}
