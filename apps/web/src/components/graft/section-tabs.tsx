import { Link, useLocation } from 'react-router'
import { useTranslations } from 'use-intl'
import { cn } from '@/lib/utils'
import { sectionIcons } from './nav-items'

const groups = {
  hosts: [
    { href: '/hosts', key: 'hosts' },
    { href: '/hosts/tokens', key: 'tokens' },
  ],
  providers: [
    { href: '/providers/issuers', key: 'issuers' },
    { href: '/providers/dns', key: 'dns' },
  ],
} as const

/** Tabs backed by routes, so each one has its own address. */
export function SectionTabs({ group }: { group: keyof typeof groups }) {
  const t = useTranslations('nav')
  const { pathname } = useLocation()
  return (
    <nav aria-label={t(group)} className="flex items-center gap-5 overflow-x-auto overflow-y-hidden border-b border-border">
      {groups[group].map((tab) => {
        const active = pathname === tab.href
        const Icon = sectionIcons[tab.key]
        return (
          <Link
            key={tab.href}
            to={tab.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex h-9 shrink-0 items-center gap-2 border-b-2 border-transparent whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground',
              active && 'border-primary font-medium text-foreground',
            )}
          >
            <Icon className={cn('size-4 shrink-0', !active && 'text-faint')} aria-hidden />
            {t(tab.key)}
          </Link>
        )
      })}
    </nav>
  )
}
