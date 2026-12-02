import type { CertificateSummary, Issuer, IssuerKind } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Tone } from '@/components/graft/tones'
import type { TrustPlatform } from '@/lib/commands'
import {
  BadgeCheck,
  Calendar,
  ChevronDown,
  ChevronRight,
  Download,
  Fingerprint as FingerprintIcon,
  Globe,
  KeyRound,
  Link2,
  Lock,
  Mail,
  Plus,
  Shield,
  ShieldCheck,
  Trash2,
  Waypoints,
} from 'lucide-react'
import { Fragment, useState } from 'react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { CommandBlock, CommandTabs } from '@/components/graft/command-block'
import { Fingerprint } from '@/components/graft/fingerprint'
import { IconBox, IssuerBadge } from '@/components/graft/graphics'
import { EmptyState, PageHeader } from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { SectionTabs } from '@/components/graft/section-tabs'
import { PendingBadge, ResultBadge } from '@/components/graft/status-badge'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/misc'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { trustCommands, trustFileName } from '@/lib/commands'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { DeleteDialog, dependentsOf } from './delete-blocked'
import { IssuerSheet } from './issuer-sheet'

const platforms: TrustPlatform[] = ['debian', 'fedora', 'macos', 'windows']

const issuerVisuals: Record<IssuerKind, { icon: LucideIcon, tone: Tone }> = {
  local_ca: { icon: Shield, tone: 'neutral' },
  letsencrypt_prod: { icon: BadgeCheck, tone: 'ok' },
  letsencrypt_staging: { icon: Lock, tone: 'warn' },
  zerossl: { icon: KeyRound, tone: 'pending' },
  custom_acme: { icon: KeyRound, tone: 'neutral' },
}

type DetailEntry = {
  icon: LucideIcon
  label: string
  value: ReactNode
  wide?: boolean
}

function Details({ issuer, dependents }: { issuer: Issuer, dependents: CertificateSummary[] }) {
  const t = useTranslations('issuers.details')
  const local = issuer.kind === 'local_ca'
  const text = (value: string | null) =>
    value
      ? <span className="font-data break-all">{value}</span>
      : <span className="text-faint">—</span>

  const rows: DetailEntry[] = local
    ? [
        {
          icon: FingerprintIcon,
          label: t('rootFingerprint'),
          value: <Fingerprint value={issuer.caFingerprint} head={12} tail={8} />,
        },
        {
          icon: Calendar,
          label: t('rootExpiry'),
          value: text(issuer.caNotAfter
            ? formatDate(issuer.caNotAfter)
            : null),
        },
      ]
    : [
        {
          icon: Globe,
          label: t('directory'),
          value: text(issuer.directoryUrl),
          wide: true,
        },
        {
          icon: Link2,
          label: t('accountUrl'),
          value: text(issuer.accountUrl),
          wide: true,
        },
        {
          icon: FingerprintIcon,
          label: t('thumbprint'),
          value: <Fingerprint value={issuer.keyThumbprint} head={10} tail={6} />,
        },
        {
          icon: KeyRound,
          label: t('eabKid'),
          value: text(issuer.eabKid),
        },
        {
          icon: Mail,
          label: t('contact'),
          value: text(issuer.email),
        },
      ]

  rows.push({
    icon: ShieldCheck,
    label: t('dependents'),
    wide: true,
    value: dependents.length === 0
      ? <span className="font-data text-muted-foreground">{issuer.dependentCertCount}</span>
      : (
          <span className="flex flex-wrap gap-1.5">
            {dependents.map(certificate => (
              <Link
                key={certificate.id}
                to={`/certificates/${certificate.id}`}
                className="inline-flex h-6 items-center rounded-md border border-border bg-muted/60 px-2 font-data text-xs text-link transition-colors hover:border-border-strong hover:underline"
              >
                {certificate.commonName}
              </Link>
            ))}
          </span>
        ),
  })

  const commands = trustCommands(issuer.id)

  return (
    <div className="flex flex-col gap-4 px-4 pt-1 pb-4">
      <div className="rounded-lg border border-border bg-card p-4 shadow-xs">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {rows.map(({ icon: Icon, label, value, wide }) => (
            <div key={label} className={cn('flex min-w-0 flex-col gap-1', wide && 'sm:col-span-2')}>
              <dt className="flex items-center gap-1.5 text-xs font-medium text-faint">
                <Icon className="size-3.5 shrink-0" aria-hidden />
                {label}
              </dt>
              <dd className="min-w-0">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {local
        ? (
            <div className="flex max-w-3xl flex-col gap-3 rounded-lg border border-border bg-card p-4 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="min-w-0 flex-1 text-muted-foreground">{t('trust')}</p>
                <Button variant="outline" asChild>
                  <a
                    href={`/api/v1/admin/issuers/${issuer.id}/root.pem`}
                    download={trustFileName(issuer.id)}
                  >
                    <Download />
                    {t('downloadRoot')}
                  </a>
                </Button>
              </div>
              <CommandTabs
                tabs={platforms.map(platform => ({
                  id: platform,
                  label: t(`platform.${platform}`),
                  content: <CommandBlock command={commands[platform]} />,
                }))}
              />
            </div>
          )
        : null}
    </div>
  )
}

export function IssuersView({
  issuers,
  certificates,
}: {
  issuers: Issuer[]
  certificates: CertificateSummary[]
}) {
  const t = useTranslations('issuers')
  const kind = useTranslations('issuerKind')
  const canWrite = useCanWrite()
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Issuer | null>(null)

  const toggle = (id: string) =>
    setExpanded((previous) => {
      const next = new Set(previous)
      if (!next.delete(id))
        next.add(id)
      return next
    })

  const add = canWrite
    ? (
        <Button onClick={() => setAdding(true)}>
          <Plus />
          {t('add')}
        </Button>
      )
    : null

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t('title')} icon={Waypoints} actions={add} />
      <SectionTabs group="providers" />
      {issuers.length === 0
        ? (
            <EmptyState graphic="providers" message={t('empty')} action={add} />
          )
        : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <span className="sr-only">{t('columns.details')}</span>
                  </TableHead>
                  <TableHead>{t('columns.name')}</TableHead>
                  <TableHead>{t('columns.kind')}</TableHead>
                  <TableHead>{t('columns.environment')}</TableHead>
                  <TableHead>{t('columns.status')}</TableHead>
                  <TableHead>{t('columns.certificates')}</TableHead>
                  <TableHead>{t('columns.created')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {issuers.map((issuer) => {
                  const open = expanded.has(issuer.id)
                  const visual = issuerVisuals[issuer.kind]
                  return (
                    <Fragment key={issuer.id}>
                      <TableRow
                        onClick={() => toggle(issuer.id)}
                        className={cn('cursor-pointer', open && 'border-b-0 bg-muted/50')}
                      >
                        <TableCell className="w-10 pr-0">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-expanded={open}
                            aria-label={t('columns.details')}
                            className="flex text-faint"
                            onClick={(event) => {
                              event.stopPropagation()
                              toggle(issuer.id)
                            }}
                          >
                            {open
                              ? <ChevronDown />
                              : <ChevronRight />}
                          </Button>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <span className="inline-flex items-center gap-2.5">
                            <IconBox icon={visual.icon} tone={visual.tone} size="sm" />
                            <span className="font-medium">{issuer.name}</span>
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {kind(issuer.kind)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <IssuerBadge environment={issuer.environment} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {issuer.status === 'pending'
                            ? (
                                <PendingBadge label={t('status.pending')} />
                              )
                            : (
                                <ResultBadge
                                  ok={issuer.status === 'valid'}
                                  label={t(`status.${issuer.status}`)}
                                />
                              )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge className="gap-1.5 bg-card font-data text-foreground tabular-nums">
                            <ShieldCheck className="text-faint" aria-hidden />
                            {issuer.dependentCertCount}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <RelativeTime value={issuer.createdAt} className="text-muted-foreground" />
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          {canWrite
                            ? (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={t('remove', { name: issuer.name })}
                                  title={t('remove', { name: issuer.name })}
                                  className="text-faint hover:text-bad"
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    setRemoving(issuer)
                                  }}
                                >
                                  <Trash2 />
                                </Button>
                              )
                            : null}
                        </TableCell>
                      </TableRow>
                      {open
                        ? (
                            <tr className="border-b border-border bg-muted/50">
                              <td colSpan={8}>
                                <Details
                                  issuer={issuer}
                                  dependents={certificates.filter(c => c.issuerId === issuer.id)}
                                />
                              </td>
                            </tr>
                          )
                        : null}
                    </Fragment>
                  )
                })}
              </TableBody>
            </Table>
          )}
      {adding
        ? <IssuerSheet onClose={() => setAdding(false)} />
        : null}
      {removing
        ? (
            <DeleteDialog
              endpoint={`/api/v1/admin/issuers/${removing.id}`}
              name={removing.name}
              dependentCount={removing.dependentCertCount}
              dependents={dependentsOf(certificates.filter(c => c.issuerId === removing.id))}
              onClose={() => setRemoving(null)}
            />
          )
        : null}
    </div>
  )
}
