import type { ReactNode } from 'react'
import type { Locale } from '@/i18n/config'
import { LOCALE_COOKIE_NAME } from '@graft/contract'
import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react'
import { IntlProvider } from 'use-intl'
import { defaultLocale, isLocale } from '@/i18n/config'
import en from '../../../messages/en.json'
import zh from '../../../messages/zh.json'

const ONE_YEAR = 60 * 60 * 24 * 365

const catalogs = { en, zh } as const

function readCookie(name: string): string | undefined {
  const prefix = `${name}=`
  const entry = document.cookie.split('; ').find(part => part.startsWith(prefix))
  return entry
    ? decodeURIComponent(entry.slice(prefix.length))
    : undefined
}

function initialLocale(): Locale {
  const saved = readCookie(LOCALE_COOKIE_NAME)
  return isLocale(saved)
    ? saved
    : defaultLocale
}

const SetLocaleContext = createContext<((locale: Locale) => void) | null>(null)

/** The console defaults to English; other locales are an explicit choice stored in a cookie. */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(initialLocale)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const change = useCallback((next: Locale) => {
    const secure = window.location.protocol === 'https:'
      ? '; Secure'
      : ''
    document.cookie = `${LOCALE_COOKIE_NAME}=${next}; Path=/; Max-Age=${ONE_YEAR}; SameSite=Lax${secure}`
    setLocale(next)
  }, [])

  const messages = useMemo(() => catalogs[locale], [locale])

  return (
    <SetLocaleContext value={change}>
      <IntlProvider locale={locale} messages={messages} timeZone="UTC">
        {children}
      </IntlProvider>
    </SetLocaleContext>
  )
}

/** Persists the locale cookie and switches language without a reload. */
export function useSetLocale(): (locale: Locale) => void {
  const value = use(SetLocaleContext)
  if (!value)
    throw new Error('LocaleProvider is missing')
  return value
}
