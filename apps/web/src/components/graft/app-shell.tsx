import type { ReactNode } from 'react'
import {
  ChevronRight,
  ChevronsUpDown,
  Command,
  KeyRound,
  LogOut,
  Menu,
  Search,
} from 'lucide-react'
import { createContext, use, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useTranslations } from 'use-intl'
import { useInstance } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Kbd } from '@/components/ui/misc'
import { apiRequest } from '@/lib/api-client'
import { useAction } from '@/lib/hooks'
import { confirmLeave } from '@/lib/leave-guard'
import { cn } from '@/lib/utils'
import { CommandPalette } from './command-palette'
import { GraftBrand } from './graphics'
import { LiveIndicator } from './live-indicator'
import { navItems } from './nav-items'

type Counts = { certificates: number, hosts: number }

const CrumbContext = createContext<(label: string | null) => void>(() => {})

/** Names the current record in the top bar breadcrumb. */
export function Breadcrumb({ label }: { label: string }) {
  const setLabel = use(CrumbContext)
  useEffect(() => {
    setLabel(label)
    return () => setLabel(null)
  }, [label, setLabel])
  return null
}

/** `rail` hides labels between 768px and 1024px; the sheet always shows them. */
function SidebarBody({ counts, rail }: { counts: Counts, rail: boolean }) {
  const t = useTranslations('nav')
  const app = useTranslations('app')
  const { pathname } = useLocation()
  const { user } = useInstance()
  const { run } = useAction()
  const label = rail ? 'max-lg:sr-only' : ''

  const signOut = () => {
    if (!confirmLeave())
      return
    void run(() => apiRequest('/api/v1/auth/logout', { method: 'POST' }), {
      refresh: false,
      onSuccess: () => window.location.assign('/login'),
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Link
        to="/"
        aria-label={app('name')}
        className={cn(
          'flex h-14 shrink-0 items-center border-b border-border px-4',
          rail && 'max-lg:justify-center max-lg:px-0',
        )}
      >
        <GraftBrand textClassName={label} />
      </Link>
      <nav aria-label={t('main')} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2.5">
        {navItems.map(({ href, key, icon: Icon }) => {
          const active = href === '/'
            ? pathname === '/'
            : pathname.startsWith(href)
          const count = key === 'certificates' || key === 'hosts'
            ? counts[key]
            : 0
          return (
            <Link
              key={href}
              to={href}
              title={t(key)}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'relative flex h-9 shrink-0 items-center gap-2.5 rounded-md border border-transparent px-2.5 whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                active && 'border-border bg-card font-medium text-foreground shadow-xs hover:bg-card',
                rail && 'max-lg:justify-center max-lg:px-0',
              )}
            >
              <Icon className={cn('size-4 shrink-0', !active && 'text-faint')} aria-hidden />
              <span className={cn('min-w-0 flex-1 truncate', label)}>{t(key)}</span>
              {count > 0
                ? (
                    <span
                      aria-label={t('attention', { count })}
                      className={cn(
                        'flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-bad/25 bg-bad/10 px-1.5 text-[0.6875rem] font-semibold text-bad tabular-nums',
                        rail && 'max-lg:absolute max-lg:-top-1 max-lg:-right-1 max-lg:h-4 max-lg:min-w-4 max-lg:border-bad max-lg:bg-card max-lg:px-1',
                      )}
                    >
                      {count}
                    </span>
                  )
                : null}
            </Link>
          )
        })}
      </nav>
      <div className="flex shrink-0 flex-col gap-2 border-t border-border p-2.5">
        <LiveIndicator labelClassName={label} rail={rail} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              aria-label={t('account', { name: user.username })}
              className={cn('h-10 w-full justify-start gap-2.5 px-2', rail && 'max-lg:justify-center max-lg:px-0')}
            >
              <span
                className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-card text-xs font-semibold text-muted-foreground uppercase"
                aria-hidden
              >
                {user.username.slice(0, 1)}
              </span>
              <span className={cn('min-w-0 flex-1 truncate text-left', label)}>{user.username}</span>
              <ChevronsUpDown className={cn('text-faint', rail && 'max-lg:hidden')} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="min-w-(--radix-dropdown-menu-trigger-width)">
            <DropdownMenuLabel>{user.email}</DropdownMenuLabel>
            <DropdownMenuItem asChild>
              <Link to="/settings/access">
                <KeyRound />
                {t('access')}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={signOut}>
              <LogOut />
              {t('signOut')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

export function AppShell({ counts, children }: { counts: Counts, children: ReactNode }) {
  const t = useTranslations('nav')
  const { pathname } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [recordLabel, setRecordLabel] = useState<string | null>(null)

  const [lastPathname, setLastPathname] = useState(pathname)
  if (pathname !== lastPathname) {
    setLastPathname(pathname)
    setMenuOpen(false)
  }

  const segments = pathname.split('/').filter(Boolean)
  const crumbs = segments.map((segment, index) => {
    const href = `/${segments.slice(0, index + 1).join('/')}`
    const key = `segments.${segment}` as Parameters<typeof t.has>[0]
    const known = t.has(key)
    return {
      href,
      label: known
        ? t(key as 'overview')
        : (recordLabel ?? segment),
      mono: !known,
    }
  })
  if (crumbs.length === 0) {
    crumbs.push({
      href: '/',
      label: t('overview'),
      mono: false,
    })
  }
  const SectionIcon = navItems.find(item => item.href !== '/' && pathname.startsWith(item.href))?.icon
    ?? navItems[0].icon

  return (
    <CrumbContext value={setRecordLabel}>
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-1.5"
      >
        {t('skip')}
      </a>
      <div className="flex min-h-screen">
        <aside className="sticky top-0 hidden h-screen w-14 shrink-0 border-r border-border bg-background md:block lg:w-60">
          <SidebarBody counts={counts} rail />
        </aside>
        <Dialog open={menuOpen} onOpenChange={setMenuOpen}>
          <DialogContent side="left" title={t('menu')} className="bg-background [&>div]:p-0">
            <SidebarBody counts={counts} rail={false} />
          </DialogContent>
        </Dialog>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 h-14 shrink-0 border-b border-border bg-background">
            <div className="mx-auto flex h-full w-full max-w-[1440px] items-center gap-3 px-3 md:px-8">
              <Button
                variant="ghost"
                size="icon"
                className="md:hidden"
                aria-label={t('menu')}
                onClick={() => setMenuOpen(true)}
              >
                <Menu />
              </Button>
              <nav aria-label={t('breadcrumb')} className="min-w-0 flex-1">
                <ol className="flex items-center gap-1.5 overflow-hidden whitespace-nowrap">
                  <li className="flex shrink-0 max-sm:hidden" aria-hidden>
                    <SectionIcon className="mr-0.5 size-4 text-faint" />
                  </li>
                  {crumbs.map((crumb, index) => (
                    <li key={crumb.href} className="flex min-w-0 items-center gap-1.5">
                      {index > 0
                        ? <ChevronRight className="size-3.5 shrink-0 text-faint/70" aria-hidden />
                        : null}
                      {index === crumbs.length - 1
                        ? (
                            <span
                              aria-current="page"
                              className={cn('truncate font-medium', crumb.mono && 'font-data')}
                            >
                              {crumb.label}
                            </span>
                          )
                        : (
                            <Link
                              to={crumb.href}
                              className="truncate text-muted-foreground transition-colors hover:text-foreground"
                            >
                              {crumb.label}
                            </Link>
                          )}
                    </li>
                  ))}
                </ol>
              </nav>
              {/* The search field may shrink on phones so the breadcrumb keeps some room. */}
              <Button
                variant="outline"
                aria-keyshortcuts="Meta+K Control+K"
                className="h-9 w-64 justify-start gap-2 pr-1.5 pl-3 font-normal text-faint hover:bg-card hover:text-foreground max-sm:max-w-[48vw] max-sm:shrink sm:w-80 md:w-96"
                onClick={() => setPaletteOpen(true)}
              >
                <Search />
                <span className="min-w-0 flex-1 truncate text-left">{t('searchPlaceholder')}</span>
                <span className="flex items-center gap-1 max-sm:hidden" aria-hidden>
                  <Kbd className="h-6 min-w-6 px-1.5"><Command /></Kbd>
                  <Kbd className="h-6 min-w-6 px-1.5">K</Kbd>
                </span>
              </Button>
            </div>
          </header>
          <main id="content" className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 md:px-8 md:py-7">
            {children}
          </main>
        </div>
      </div>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </CrumbContext>
  )
}
