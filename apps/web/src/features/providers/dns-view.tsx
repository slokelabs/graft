import type { CertificateSummary, DnsProvider, DnsProviderType } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { DnsSheetMode } from './dns-sheet'
import type { Tone } from '@/components/graft/tones'
import {
  CheckCircle2,
  Cloud,
  Globe,
  KeyRound,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  Webhook,
  X,
  XCircle,
} from 'lucide-react'
import { Fragment, useState } from 'react'
import { useTranslations } from 'use-intl'
import { IconBox } from '@/components/graft/graphics'
import { EmptyState, Notice, PageHeader } from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { SectionTabs } from '@/components/graft/section-tabs'
import { ResultBadge } from '@/components/graft/status-badge'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/misc'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { apiRequest } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { DeleteDialog, dependentsOf } from './delete-blocked'
import { DnsSheet } from './dns-sheet'

type TestResult = {
  ok: boolean
  steps: Array<{ name: string, ok: boolean, detail: string }>
}

type TestState = { running: true } | { running: false, result?: TestResult, failure?: string }

const providerVisuals: Record<DnsProviderType, { icon: LucideIcon, tone: Tone }> = {
  cloudflare: { icon: Cloud, tone: 'pending' },
  route53: { icon: Globe, tone: 'plain' },
  alidns: { icon: Globe, tone: 'plain' },
  webhook: { icon: Webhook, tone: 'neutral' },
  manual: { icon: Terminal, tone: 'neutral' },
}

function TestOutput({ state, onDismiss }: { state: TestState, onDismiss: () => void }) {
  const t = useTranslations('dns.test')

  if (state.running) {
    return (
      <div className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-4 py-3 text-muted-foreground shadow-xs" role="status">
        <LoaderCircle className="size-4 shrink-0 animate-spin text-link" aria-hidden />
        <span>{t('running')}</span>
      </div>
    )
  }

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border bg-card shadow-xs',
        state.failure || (state.result && !state.result.ok)
          ? 'border-bad/40'
          : 'border-border',
      )}
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/25 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {state.result
            ? (
                <ResultBadge
                  ok={state.result.ok}
                  label={t(state.result.ok ? 'passed' : 'failed')}
                />
              )
            : (
                <ResultBadge ok={false} label={t('failed')} />
              )}
        </div>
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          <X />
          {t('dismiss')}
        </Button>
      </div>
      <div className="p-4">
        {state.failure
          ? (
              <p className="flex items-start gap-2 text-bad">
                <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span className="min-w-0 break-words">{state.failure}</span>
              </p>
            )
          : null}
        {state.result
          ? (
              <ol className="flex flex-col divide-y divide-border">
                {state.result.steps.map(step => (
                  <li
                    key={`${step.name}-${step.detail}`}
                    className="flex items-start gap-2.5 py-2 first:pt-0 last:pb-0"
                  >
                    {step.ok
                      ? (
                          <CheckCircle2
                            className="mt-0.5 size-4 shrink-0 text-ok"
                            aria-label={t('stepOk')}
                          />
                        )
                      : (
                          <XCircle
                            className="mt-0.5 size-4 shrink-0 text-bad"
                            aria-label={t('stepFailed')}
                          />
                        )}
                    <span className="shrink-0 font-data font-medium">{step.name}</span>
                    <span className="min-w-0 flex-1 break-words text-muted-foreground">
                      {step.detail}
                    </span>
                  </li>
                ))}
              </ol>
            )
          : null}
      </div>
    </div>
  )
}

export function DnsView({
  providers,
  certificates,
}: {
  providers: DnsProvider[]
  certificates: CertificateSummary[]
}) {
  const t = useTranslations('dns')
  const typeLabel = useTranslations('providerType')
  const canWrite = useCanWrite()
  const errorMessage = useErrorMessage()
  const { run } = useAction()
  const [sheet, setSheet] = useState<DnsSheetMode | null>(null)
  const [removing, setRemoving] = useState<DnsProvider | null>(null)
  const [tests, setTests] = useState<Record<string, TestState>>({})

  const setTest = (id: string, state: TestState | null) =>
    setTests((previous) => {
      const next = { ...previous }
      if (state)
        next[id] = state
      else delete next[id]
      return next
    })

  const test = (provider: DnsProvider) => {
    setTest(provider.id, { running: true })
    // Each provider tests independently, so results are tracked per row.
    void run(
      () =>
        apiRequest<TestResult>(`/api/v1/admin/dns-providers/${provider.id}/test`, {
          method: 'POST',
        }),
      {
        onSuccess: result => setTest(provider.id, { running: false, result }),
        onError: error =>
          setTest(provider.id, {
            running: false,
            failure: errorMessage(error),
          }),
      },
    )
  }

  const add = canWrite
    ? (
        <Button onClick={() => setSheet({ kind: 'create' })}>
          <Plus />
          {t('add')}
        </Button>
      )
    : null

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t('title')} icon={Globe} actions={add} />
      <SectionTabs group="providers" />
      {providers.length === 0
        ? (
            <EmptyState graphic="providers" message={t('empty')} action={add} />
          )
        : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.name')}</TableHead>
                  <TableHead>{t('columns.type')}</TableHead>
                  <TableHead>{t('columns.zones')}</TableHead>
                  <TableHead>{t('columns.credentials')}</TableHead>
                  <TableHead>{t('columns.verified')}</TableHead>
                  <TableHead>{t('columns.certificates')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {providers.map((provider) => {
                  const state = tests[provider.id]
                  const visual = providerVisuals[provider.type]
                  return (
                    <Fragment key={provider.id}>
                      <TableRow className={cn(state && 'border-b-0 bg-muted/40')}>
                        <TableCell className="whitespace-nowrap">
                          <span className="inline-flex items-center gap-2.5">
                            <IconBox icon={visual.icon} tone={visual.tone} size="sm" />
                            <span className="font-medium">{provider.name}</span>
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {typeLabel(provider.type)}
                        </TableCell>
                        <TableCell>
                          <span className="flex max-w-72 flex-wrap items-center gap-1.5">
                            {provider.zones.length === 0
                              ? (
                                  <span className="text-faint">—</span>
                                )
                              : (
                                  provider.zones.map(zone => (
                                    <Badge key={zone} className="bg-card font-mono text-foreground">
                                      <Globe className="text-faint" aria-hidden />
                                      {zone}
                                    </Badge>
                                  ))
                                )}
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <span className="inline-flex items-center gap-2.5">
                            {provider.credentialHint
                              ? (
                                  <span className="inline-flex items-center gap-1.5 font-data text-muted-foreground">
                                    <KeyRound className="size-3.5 shrink-0 text-faint" aria-hidden />
                                    {provider.credentialHint}
                                  </span>
                                )
                              : <span className="font-data text-faint">—</span>}
                            {canWrite && provider.type !== 'manual'
                              ? (
                                  <Button
                                    variant="link"
                                    size="inline"
                                    onClick={() => setSheet({ kind: 'credentials', provider })}
                                  >
                                    {t('replace')}
                                  </Button>
                                )
                              : null}
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {provider.lastVerifyStatus === 'untested'
                            ? (
                                <ResultBadge ok={false} tone="neutral" label={t('untested')} />
                              )
                            : (
                                <span className="inline-flex items-center gap-2">
                                  <ResultBadge
                                    ok={provider.lastVerifyStatus === 'ok'}
                                    label={t(`verify.${provider.lastVerifyStatus}`)}
                                  />
                                  <RelativeTime
                                    value={provider.lastVerifiedAt}
                                    className="text-xs text-faint"
                                  />
                                </span>
                              )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge className="gap-1.5 bg-card font-data text-foreground tabular-nums">
                            <ShieldCheck className="text-faint" aria-hidden />
                            {provider.dependentCertCount}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          {canWrite
                            ? (
                                <span className="inline-flex items-center gap-1.5">
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={state?.running}
                                    onClick={() => test(provider)}
                                  >
                                    <RefreshCw
                                      className={state?.running ? 'animate-spin-slow' : undefined}
                                    />
                                    {t('testAction')}
                                  </Button>
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t('more', { name: provider.name })}
                                      >
                                        <MoreHorizontal />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent>
                                      <DropdownMenuItem
                                        onSelect={() => setSheet({ kind: 'edit', provider })}
                                      >
                                        <Pencil />
                                        {t('edit')}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        destructive
                                        onSelect={() => setRemoving(provider)}
                                      >
                                        <Trash2 />
                                        {t('remove')}
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </span>
                              )
                            : null}
                        </TableCell>
                      </TableRow>
                      {state
                        ? (
                            <tr className="border-b border-border bg-muted/40">
                              <td colSpan={7} className="px-4 pt-1 pb-4">
                                <TestOutput
                                  state={state}
                                  onDismiss={() => setTest(provider.id, null)}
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
      {providers.some(provider => provider.type === 'manual')
        ? (
            <Notice>{t('manualNote')}</Notice>
          )
        : null}
      {sheet
        ? <DnsSheet mode={sheet} onClose={() => setSheet(null)} />
        : null}
      {removing
        ? (
            <DeleteDialog
              endpoint={`/api/v1/admin/dns-providers/${removing.id}`}
              name={removing.name}
              dependentCount={removing.dependentCertCount}
              dependents={dependentsOf(certificates.filter(c => c.dnsProviderId === removing.id))}
              onClose={() => setRemoving(null)}
            />
          )
        : null}
    </div>
  )
}
