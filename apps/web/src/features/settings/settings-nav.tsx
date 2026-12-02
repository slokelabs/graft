import { Bell, Cpu, RefreshCw, ShieldCheck, SlidersHorizontal } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import { useTranslations } from 'use-intl'
import { cn } from '@/lib/utils'

const pages = [
  { key: 'general', icon: SlidersHorizontal },
  { key: 'renewal', icon: RefreshCw },
  { key: 'access', icon: ShieldCheck },
  { key: 'notifications', icon: Bell },
  { key: 'system', icon: Cpu },
] as const

export function SettingsNav() {
  const t = useTranslations('nav')
  const { pathname } = useLocation()
  return (
    <nav aria-label={t('settings')} className="flex gap-0.5 overflow-x-auto md:flex-col">
      {pages.map(({ key, icon: Icon }) => {
        const href = `/settings/${key}`
        const active = pathname === href
        return (
          <Link
            key={key}
            to={href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex h-9 shrink-0 items-center gap-2.5 rounded-md border border-transparent px-3 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
              active && 'border-border bg-card font-medium text-foreground shadow-xs hover:bg-card',
            )}
          >
            <Icon
              className={cn('size-4 shrink-0', active ? 'text-foreground' : 'text-faint')}
              aria-hidden
            />
            {t(`segments.${key}`)}
          </Link>
        )
      })}
    </nav>
  )
}
