import type { CertificateSummary, HostSummary } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { sanMatchesHostname } from '@graft/contract'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Command } from 'cmdk'
import { Plus, RefreshCw, Search, Server, ShieldCheck, ShieldPlus, Terminal } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useTranslations } from 'use-intl'
import { useCanWrite } from '@/components/providers/instance'
import { Kbd } from '@/components/ui/misc'
import { apiRequest } from '@/lib/api-client'
import { copyText } from '@/lib/clipboard'
import { PULL_COMMAND } from '@/lib/commands'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { confirmLeave } from '@/lib/leave-guard'
import { ConfirmDialog } from './confirm-dialog'
import { IconBox } from './graphics'
import { navItems, sectionIcons } from './nav-items'

type Mode = 'root' | 'renew'

const [overview, certificatesPage, hostsPage, , auditPage, settingsPage] = navItems

const pages = [
  overview,
  certificatesPage,
  hostsPage,
  { href: '/hosts/tokens', key: 'tokens', icon: sectionIcons.tokens },
  { href: '/providers/issuers', key: 'issuers', icon: sectionIcons.issuers },
  { href: '/providers/dns', key: 'dns', icon: sectionIcons.dns },
  auditPage,
  { ...settingsPage, href: '/settings/general' },
] as const

/** Substring match, plus hostname-to-SAN matching so `api.example.com` finds `*.example.com`. */
function filter(value: string, search: string, keywords: string[] = []): number {
  const query = search.trim().toLowerCase()
  if (!query)
    return 1
  const haystack = [value, ...keywords].join(' ').toLowerCase()
  if (query.split(/\s+/).every(part => haystack.includes(part)))
    return 1
  return keywords.some(keyword => sanMatchesHostname(keyword, query))
    ? 0.5
    : 0
}

function Group({ heading, children }: { heading: string, children: ReactNode }) {
  return (
    <Command.Group
      heading={heading}
      className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-faint"
    >
      {children}
    </Command.Group>
  )
}

function Hint({ keys, label }: { keys: string[], label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="flex gap-1">
        {keys.map(key => <Kbd key={key}>{key}</Kbd>)}
      </span>
      {label}
    </span>
  )
}

function Item({
  value,
  keywords,
  icon,
  onSelect,
  children,
}: {
  value: string
  keywords?: string[]
  icon: LucideIcon
  onSelect: () => void
  children: ReactNode
}) {
  return (
    <Command.Item
      value={value}
      keywords={keywords}
      onSelect={onSelect}
      className="group flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2.5 py-1.5 data-[selected=true]:bg-muted"
    >
      <IconBox icon={icon} tone="plain" size="sm" className="text-faint group-data-[selected=true]:border-border-strong group-data-[selected=true]:text-foreground" />
      <span className="flex min-w-0 flex-1 items-center justify-between gap-4">{children}</span>
    </Command.Item>
  )
}

type CommandPaletteProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const t = useTranslations('palette')
  const nav = useTranslations('nav')
  const navigate = useNavigate()
  const canWrite = useCanWrite()
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [mode, setMode] = useState<Mode>('root')
  const [search, setSearch] = useState('')
  const [certificates, setCertificates] = useState<CertificateSummary[] | null>(null)
  const [hosts, setHosts] = useState<HostSummary[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [renewTarget, setRenewTarget] = useState<CertificateSummary | null>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onOpenChange])

  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setMode('root')
      setSearch('')
      setLoadError(null)
    }
  }

  useEffect(() => {
    if (!open)
      return
    const controller = new AbortController()
    const signal = controller.signal
    Promise.all([
      apiRequest<{ certificates: CertificateSummary[] }>('/api/v1/admin/certificates', { signal }),
      apiRequest<{ hosts: HostSummary[] }>('/api/v1/admin/hosts', { signal }),
    ])
      .then(([certs, hostList]) => {
        setCertificates(certs.certificates)
        setHosts(hostList.hosts)
      })
      .catch((error) => {
        if (!signal.aborted)
          setLoadError(errorMessage(error))
      })
    return () => controller.abort()
  }, [open, errorMessage])

  const go = (href: string) => {
    if (!confirmLeave())
      return
    onOpenChange(false)
    navigate(href)
  }

  const copyPull = async () => {
    onOpenChange(false)
    toast((await copyText(PULL_COMMAND))
      ? t('pullCopied')
      : t('pullManual', { command: PULL_COMMAND }))
  }

  const renew = (certificate: CertificateSummary) =>
    run(
      () => apiRequest(`/api/v1/admin/certificates/${certificate.id}/renew`, { method: 'POST' }),
      {
        success: t('renewStarted', { name: certificate.commonName }),
      },
    ).then(() => setRenewTarget(null))

  const chooseRenewal = (certificate: CertificateSummary) => {
    onOpenChange(false)
    setRenewTarget(certificate)
  }

  const certificateItems = (onSelect: (certificate: CertificateSummary) => void) =>
    certificates?.map(certificate => (
      <Item
        key={certificate.id}
        icon={ShieldCheck}
        value={`${certificate.commonName} ${certificate.id}`}
        keywords={[certificate.name, ...certificate.subjectAltNames]}
        onSelect={() => onSelect(certificate)}
      >
        <span className="min-w-0 truncate font-data">{certificate.commonName}</span>
        <span className="shrink-0 text-data whitespace-nowrap text-faint">{certificate.issuerName}</span>
      </Item>
    ))

  return (
    <>
      <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-overlay" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="fixed top-[12vh] left-1/2 z-50 w-[calc(100vw-2rem)] max-w-2xl -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-popover shadow-xl outline-none"
          >
            <DialogPrimitive.Title className="sr-only">{t('title')}</DialogPrimitive.Title>
            <Command
              label={t('title')}
              filter={filter}
              loop
              onKeyDown={(event) => {
                if (mode !== 'root' && event.key === 'Backspace' && !search)
                  setMode('root')
              }}
            >
              <div className="flex items-center gap-3 border-b border-border px-4">
                <Search className="size-4 shrink-0 text-faint" aria-hidden />
                <Command.Input
                  value={search}
                  onValueChange={setSearch}
                  placeholder={mode === 'renew'
                    ? t('renewPlaceholder')
                    : t('placeholder')}
                  className="h-13 min-w-0 flex-1 bg-transparent text-base outline-none focus-visible:outline-none"
                />
                <DialogPrimitive.Close
                  className="shrink-0 rounded-sm"
                  aria-label={t('hints.close')}
                >
                  <Kbd>esc</Kbd>
                </DialogPrimitive.Close>
              </div>
              <Command.List className="max-h-[min(50vh,26rem)] scroll-py-2 overflow-y-auto px-2 pb-2">
                <Command.Empty className="px-3 py-8 text-center text-muted-foreground">
                  {t('empty')}
                </Command.Empty>
                {loadError
                  ? <p className="px-3 py-2 text-bad">{loadError}</p>
                  : null}
                {mode === 'renew'
                  ? (
                      <Group heading={t('renew')}>{certificateItems(chooseRenewal)}</Group>
                    )
                  : (
                      <>
                        <Group heading={t('actions')}>
                          {canWrite
                            ? (
                                <>
                                  <Item icon={ShieldPlus} value={t('requestCertificate')} onSelect={() => go('/certificates/new')}>
                                    {t('requestCertificate')}
                                  </Item>
                                  <Item icon={Plus} value={t('addHost')} onSelect={() => go('/hosts/new')}>
                                    {t('addHost')}
                                  </Item>
                                  <Item
                                    icon={RefreshCw}
                                    value={t('renewEllipsis')}
                                    onSelect={() => {
                                      setSearch('')
                                      setMode('renew')
                                    }}
                                  >
                                    {t('renewEllipsis')}
                                  </Item>
                                </>
                              )
                            : null}
                          <Item icon={Terminal} value={t('copyPull')} onSelect={copyPull}>
                            <span className="truncate">{t('copyPull')}</span>
                            <span className="shrink-0 font-data whitespace-nowrap text-faint max-sm:hidden">{PULL_COMMAND}</span>
                          </Item>
                        </Group>
                        {certificates?.length
                          ? (
                              <Group heading={nav('certificates')}>
                                {certificateItems(certificate => go(`/certificates/${certificate.id}`))}
                              </Group>
                            )
                          : null}
                        {hosts?.length
                          ? (
                              <Group heading={nav('hosts')}>
                                {hosts.map(host => (
                                  <Item
                                    key={host.id}
                                    icon={Server}
                                    value={`${host.name} ${host.id}`}
                                    keywords={[host.ip ?? '', ...host.labels]}
                                    onSelect={() => go(`/hosts/${host.id}`)}
                                  >
                                    <span className="min-w-0 truncate font-data">{host.name}</span>
                                    <span className="shrink-0 font-data text-faint">{host.ip}</span>
                                  </Item>
                                ))}
                              </Group>
                            )
                          : null}
                        <Group heading={t('pages')}>
                          {pages.map(page => (
                            <Item
                              key={page.href}
                              icon={page.icon}
                              value={`${nav(page.key)} ${page.href}`}
                              onSelect={() => go(page.href)}
                            >
                              {nav(page.key)}
                            </Item>
                          ))}
                        </Group>
                      </>
                    )}
              </Command.List>
              <div
                className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-muted/50 px-4 py-2.5 text-xs text-faint"
                aria-hidden
              >
                <Hint keys={['↑', '↓']} label={t('hints.navigate')} />
                <Hint keys={['↵']} label={t('hints.select')} />
                {mode === 'renew'
                  ? <Hint keys={['⌫']} label={t('hints.back')} />
                  : null}
                <Hint keys={['esc']} label={t('hints.close')} />
              </div>
            </Command>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <ConfirmDialog
        open={renewTarget !== null}
        onOpenChange={(next) => {
          if (!next)
            setRenewTarget(null)
        }}
        title={t('renewTitle')}
        description={t('renewDescription', { name: renewTarget?.commonName ?? '' })}
        confirmLabel={t('renewConfirm')}
        pending={pending}
        onConfirm={() => {
          if (renewTarget)
            void renew(renewTarget)
        }}
      />
    </>
  )
}
