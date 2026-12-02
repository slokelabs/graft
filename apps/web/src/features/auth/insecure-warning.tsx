import { useSyncExternalStore } from 'react'
import { useTranslations } from 'use-intl'
import { Notice } from '@/components/graft/layout'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function subscribeNever() {
  return () => {}
}

function isInsecure() {
  const { protocol, hostname } = window.location
  return protocol === 'http:' && !LOOPBACK.has(hostname) && !hostname.endsWith('.localhost')
}

/** Shown when credentials would cross the network unencrypted. */
export function InsecureWarning() {
  const t = useTranslations('login')
  const insecure = useSyncExternalStore(subscribeNever, isInsecure, () => false)

  return insecure
    ? <Notice tone="warn">{t('insecure')}</Notice>
    : null
}
