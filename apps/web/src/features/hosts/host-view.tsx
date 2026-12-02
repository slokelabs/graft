import type {
  CertificateSummary,
  HostDetail,
  HostGrantView,
  HostSummary,
  IssuedTokenResponse,
  PullEvent,
} from '@graft/contract'
import type { Tone } from '@/components/graft/graphics'
import { ChevronDown, ChevronRight, KeyRound, Pencil, Plus, Server, ShieldCheck, ShieldOff, SquarePen, Trash2 } from 'lucide-react'
import { Fragment, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslations } from 'use-intl'
import { Breadcrumb } from '@/components/graft/app-shell'
import { ConfirmDialog } from '@/components/graft/confirm-dialog'
import { Fingerprint } from '@/components/graft/fingerprint'
import { EventIcon, IconBox, PlatformBadge } from '@/components/graft/graphics'
import {
  DetailLayout,
  EmptyState,
  Notice,
  PageHeader,
  PropertyList,
  Section,
} from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { ResultBadge, SyncBadge } from '@/components/graft/status-badge'
import { useCanWrite } from '@/components/providers/instance'
import { useNow } from '@/components/providers/now'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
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
import { formatDateTime } from '@/lib/format'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { draftsFromGrants, GrantsEditor, grantsFromDrafts } from './grants-editor'
import { parseLabels } from './new-host-flow'
import { IssuedTokenDialog, TokensPanel, tokenState } from './tokens-panel'

type DialogName = 'edit' | 'grants' | 'delete' | 'revoke' | null

function syncTone(state: HostDetail['syncState']): Tone {
  if (state === 'in_sync')
    return 'ok'
  if (state === 'behind')
    return 'warn'
  if (state === 'apply_failed')
    return 'bad'
  return 'neutral'
}

function GrantsTable({ grants }: { grants: HostGrantView[] }) {
  const t = useTranslations('host.grants')
  const [toggled, setToggled] = useState<Set<string>>(() => new Set())

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('columns.certificate')}</TableHead>
          <TableHead>{t('columns.state')}</TableHead>
          <TableHead>{t('columns.expected')}</TableHead>
          <TableHead>{t('columns.pulled')}</TableHead>
          <TableHead>{t('columns.applied')}</TableHead>
          <TableHead>{t('columns.hook')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {grants.map((grant) => {
          const hookFailed = grant.lastHookExitCode !== null && grant.lastHookExitCode !== 0
          // Failed hooks start expanded; the toggle flips whichever default applies.
          const open = hookFailed !== toggled.has(grant.id)
          const matches = (value: string | null) =>
            value && grant.expectedFingerprint && value !== grant.expectedFingerprint
              ? 'text-warn'
              : 'text-muted-foreground'
          return (
            <Fragment key={grant.id}>
              <TableRow>
                <TableCell>
                  <Link
                    to={`/certificates/${grant.certificateId}`}
                    className="font-data font-medium hover:underline"
                  >
                    {grant.commonName}
                  </Link>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {/* "Behind" is a state to resolve, not an error. */}
                  <ResultBadge
                    ok={!hookFailed && grant.inSync}
                    tone={
                      hookFailed
                        ? 'bad'
                        : grant.inSync
                          ? 'ok'
                          : 'warn'
                    }
                    label={t(hookFailed
                      ? 'applyFailed'
                      : grant.inSync ? 'inSync' : 'behind')}
                  />
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Fingerprint value={grant.expectedFingerprint} head={5} tail={5} />
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="flex flex-col">
                    <Fingerprint
                      value={grant.pulledFingerprint}
                      head={5}
                      tail={5}
                      className={matches(grant.pulledFingerprint)}
                    />
                    <span className="text-xs text-faint">
                      <RelativeTime value={grant.lastPullAt} fallback={t('never')} />
                    </span>
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="flex flex-col">
                    <Fingerprint
                      value={grant.appliedFingerprint}
                      head={5}
                      tail={5}
                      className={matches(grant.appliedFingerprint)}
                    />
                    <span className="text-xs text-faint">
                      <RelativeTime value={grant.lastAppliedAt} fallback={t('never')} />
                    </span>
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={open}
                    onClick={() =>
                      setToggled((previous) => {
                        const next = new Set(previous)
                        if (!next.delete(grant.id))
                          next.add(grant.id)
                        return next
                      })}
                    className="font-data"
                  >
                    {open
                      ? <ChevronDown aria-hidden />
                      : <ChevronRight aria-hidden />}
                    {grant.lastHookExitCode === null
                      ? <span className="text-faint">{t('noHook')}</span>
                      : (
                          <Badge
                            className={cn(
                              'h-5 border font-data font-medium',
                              hookFailed
                                ? 'border-bad/25 bg-bad/10 text-bad'
                                : 'border-ok/25 bg-ok/10 text-ok',
                            )}
                          >
                            {t('exit', { code: grant.lastHookExitCode })}
                          </Badge>
                        )}
                  </Button>
                </TableCell>
              </TableRow>
              {open
                ? (
                    <tr className="border-b border-border">
                      <td colSpan={6} className="bg-muted/40 px-4 py-3">
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <p className="label-micro text-faint">{t('output')}</p>
                          <pre
                            className={cn(
                              'max-h-52 overflow-auto rounded-md border bg-card p-3 font-data whitespace-pre-wrap [overflow-wrap:anywhere]',
                              hookFailed ? 'border-bad/30 text-bad' : 'border-border',
                            )}
                          >
                            {grant.lastHookOutput || t('noOutput')}
                          </pre>
                        </div>
                      </td>
                    </tr>
                  )
                : null}
            </Fragment>
          )
        })}
      </TableBody>
    </Table>
  )
}

function EventRow({ event }: { event: PullEvent }) {
  const type = useTranslations('pullEvent')
  const failed = event.eventType.endsWith('_error')
  const status = event.httpStatus ?? null
  return (
    <TableRow>
      <TableCell className="font-data whitespace-nowrap text-muted-foreground">
        {formatDateTime(event.createdAt)}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        <span className="flex items-center gap-2.5">
          <EventIcon
            event={event.eventType}
            result={failed
              ? 'error'
              : undefined}
          />
          <span className={cn('font-medium', failed && 'text-bad')}>{type(event.eventType)}</span>
        </span>
      </TableCell>
      <TableCell className="font-data whitespace-nowrap text-muted-foreground">
        {event.certificateName ?? '—'}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {status === null
          ? <span className="text-faint">—</span>
          : (
              <Badge
                className={cn(
                  'font-data',
                  status >= 400
                    ? 'border-bad/25 bg-bad/10 text-bad'
                    : 'border-ok/25 bg-ok/10 text-ok',
                )}
              >
                {status}
              </Badge>
            )}
      </TableCell>
      <TableCell className="max-w-96 truncate font-data text-muted-foreground" title={event.message ?? undefined}>
        {event.message ?? '—'}
      </TableCell>
    </TableRow>
  )
}

function Events({ events }: { events: PullEvent[] }) {
  const t = useTranslations('host.events')

  if (events.length === 0)
    return <EmptyState graphic="audit" message={t('empty')} />

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('columns.time')}</TableHead>
          <TableHead>{t('columns.event')}</TableHead>
          <TableHead>{t('columns.certificate')}</TableHead>
          <TableHead>{t('columns.http')}</TableHead>
          <TableHead>{t('columns.message')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {events.map(event => (
          <EventRow key={event.id} event={event} />
        ))}
      </TableBody>
    </Table>
  )
}

type Props = {
  host: HostDetail
  hosts: HostSummary[]
  certificates: CertificateSummary[]
  installChecksum: string | null
}

export function HostView({ host, hosts, certificates, installChecksum }: Props) {
  const t = useTranslations('host')
  const tokenT = useTranslations('tokens')
  const canWrite = useCanWrite()
  const navigate = useNavigate()
  const now = useNow()
  const { pending, run } = useAction()
  const [dialog, setDialog] = useState<DialogName>(null)
  const [creatingToken, setCreatingToken] = useState(false)
  const [issued, setIssued] = useState<IssuedTokenResponse | null>(null)
  const base = `/api/v1/admin/hosts/${host.id}`
  const activeTokens = host.tokens.filter(token => tokenState(token, now) === 'active')
  const close = () => setDialog(null)

  const enroll = () =>
    run(
      () =>
        apiRequest<IssuedTokenResponse>('/api/v1/admin/tokens', {
          method: 'POST',
          body: { type: 'enrollment', hostId: host.id },
        }),
      { onSuccess: setIssued },
    )

  const revokeAccess = () =>
    run(
      async () => {
        for (const token of activeTokens) {
          await apiRequest(`/api/v1/admin/tokens/${token.id}/revoke`, { method: 'POST' })
        }
      },
      {
        success: t('revokeDialog.done'),
        onSuccess: close,
      },
    )

  const text = (value: string | null) =>
    value
      ? <span className="font-data">{value}</span>
      : <span className="text-faint">—</span>

  return (
    <div className="flex flex-col gap-5">
      <Breadcrumb label={host.name} />
      <PageHeader
        title={(
          <span className="flex min-w-0 items-center gap-3">
            <IconBox icon={Server} tone={syncTone(host.syncState)} size="lg" />
            <span className="min-w-0 truncate font-mono">{host.name}</span>
          </span>
        )}
        meta={(
          <>
            <SyncBadge state={host.syncState} />
            <PlatformBadge platform={host.platform} arch={host.arch} />
          </>
        )}
        actions={canWrite
          ? (
              <>
                <Button variant="ghost" size="icon" title={t('actions.edit')} aria-label={t('actions.edit')} onClick={() => setDialog('edit')}>
                  <SquarePen aria-hidden />
                </Button>
                <Button onClick={() => setCreatingToken(true)}>
                  <Plus />
                  {tokenT('create')}
                </Button>
                <Button variant="outline" onClick={() => setDialog('grants')}>
                  <Pencil />
                  {t('actions.grants')}
                </Button>
                <Button variant="outline" className="text-bad" onClick={() => setDialog('delete')}>
                  <Trash2 />
                  {t('actions.delete')}
                </Button>
              </>
            )
          : null}
      />
      <DetailLayout
        rail={(
          <PropertyList
            items={[
              {
                label: t('properties.platform'),
                value: <PlatformBadge platform={host.platform} />,
              },
              {
                label: t('properties.arch'),
                value: text(host.arch),
              },
              {
                label: t('properties.version'),
                value: host.agentVersion
                  ? <Badge className="font-data">{host.agentVersion}</Badge>
                  : <span className="text-faint">—</span>,
              },
              {
                label: t('properties.ip'),
                value: text(host.ip),
              },
              {
                label: t('properties.lastSeen'),
                value: <RelativeTime value={host.lastSeenAt} fallback={t('never')} />,
              },
              {
                label: t('properties.labels'),
                value: host.labels.length
                  ? (
                      <span className="flex flex-wrap gap-1">
                        {host.labels.map(label => <Badge key={label}>{label}</Badge>)}
                      </span>
                    )
                  : <span className="text-faint">—</span>,
              },
              {
                label: t('properties.created'),
                value: <RelativeTime value={host.createdAt} />,
              },
              {
                label: t('properties.id'),
                value: <Fingerprint value={host.id} head={9} tail={4} />,
              },
            ]}
          />
        )}
      >
        <Section
          title={t('sections.certificates')}
          icon={ShieldCheck}
          actions={canWrite
            ? (
                <Button variant="outline" size="sm" onClick={() => setDialog('grants')}>
                  <Pencil />
                  {t('actions.grants')}
                </Button>
              )
            : null}
        >
          {host.grants.length > 0
            ? (
                <GrantsTable grants={host.grants} />
              )
            : (
                <EmptyState graphic="certificates" message={t('grants.empty')} />
              )}
        </Section>
        <Section
          title={t('sections.tokens')}
          icon={KeyRound}
          actions={canWrite
            ? (
                <span className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" disabled={pending} onClick={enroll}>
                    <KeyRound />
                    {t('actions.enroll')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={activeTokens.length === 0}
                    onClick={() => setDialog('revoke')}
                  >
                    <ShieldOff />
                    {t('actions.revoke')}
                  </Button>
                </span>
              )
            : null}
        >
          <TokensPanel
            tokens={host.tokens}
            hosts={hosts}
            fixedHostId={host.id}
            installChecksum={installChecksum}
            creating={creatingToken}
            onCreatingChange={setCreatingToken}
          />
        </Section>
        <Section title={t('sections.events')}>
          <Events events={host.recentEvents} />
        </Section>
      </DetailLayout>

      {dialog === 'edit'
        ? <EditDialog host={host} onClose={close} />
        : null}
      {dialog === 'grants'
        ? (
            <GrantsSheet host={host} certificates={certificates} onClose={close} />
          )
        : null}
      <ConfirmDialog
        open={dialog === 'revoke'}
        onOpenChange={close}
        title={t('revokeDialog.title')}
        description={t('revokeDialog.description', { count: activeTokens.length })}
        confirmLabel={t('revokeDialog.confirm')}
        destructive
        pending={pending}
        onConfirm={() => void revokeAccess()}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={close}
        title={t('deleteDialog.title')}
        description={t('deleteDialog.description', { name: host.name })}
        confirmLabel={t('deleteDialog.confirm')}
        destructive
        pending={pending}
        onConfirm={() =>
          run(() => apiRequest(base, { method: 'DELETE' }), {
            success: t('deleteDialog.done'),
            refresh: false,
            onSuccess: () => navigate('/hosts'),
          })}
      />
      {issued
        ? (
            <IssuedTokenDialog
              key={issued.record.id}
              issued={issued}
              installChecksum={installChecksum}
              onClose={() => setIssued(null)}
            />
          )
        : null}
    </div>
  )
}

function EditDialog({ host, onClose }: { host: HostDetail, onClose: () => void }) {
  const t = useTranslations('host.editDialog')
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [name, setName] = useState(host.name)
  const [labels, setLabels] = useState(host.labels.join(', '))
  const [failure, setFailure] = useState<string | null>(null)

  const save = () => {
    if (!name.trim())
      return
    void run(
      () =>
        apiRequest(`/api/v1/admin/hosts/${host.id}`, {
          method: 'PATCH',
          body: {
            name: name.trim(),
            labels: parseLabels(labels),
          },
        }),
      {
        success: t('done'),
        onSuccess: onClose,
        onError: error => setFailure(errorMessage(error)),
      },
    )
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('title')}
      confirmLabel={t('confirm')}
      pending={pending}
      disabled={!name.trim()}
      onConfirm={save}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <Field label={t('name')} htmlFor="edit-name">
          <Input
            id="edit-name"
            value={name}
            maxLength={120}
            onChange={event => setName(event.target.value)}
            className="font-data"
          />
        </Field>
        <Field label={t('labels')} htmlFor="edit-labels" hint={t('labelsHint')}>
          <Input id="edit-labels" value={labels} onChange={e => setLabels(e.target.value)} />
        </Field>
        <button type="submit" className="sr-only" tabIndex={-1} aria-hidden>
          {t('confirm')}
        </button>
        {failure
          ? <Notice tone="bad">{failure}</Notice>
          : null}
      </form>
    </ConfirmDialog>
  )
}

function GrantsSheet({
  host,
  certificates,
  onClose,
}: {
  host: HostDetail
  certificates: CertificateSummary[]
  onClose: () => void
}) {
  const t = useTranslations('host.grantsSheet')
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  // Captured once so live refreshes do not overwrite edits in progress.
  const [drafts, setDrafts] = useState(() => draftsFromGrants(host.grants))
  const [failure, setFailure] = useState<string | null>(null)

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        side="right"
        title={t('title')}
        description={t('description')}
        className="max-w-xl"
        footer={(
          <>
            <Button variant="outline" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button
              disabled={pending}
              onClick={() =>
                run(
                  () =>
                    apiRequest(`/api/v1/admin/hosts/${host.id}/grants`, {
                      method: 'PUT',
                      body: {
                        grants: grantsFromDrafts(drafts),
                      },
                    }),
                  {
                    success: t('done'),
                    onSuccess: onClose,
                    onError: error => setFailure(errorMessage(error)),
                  },
                )}
            >
              {t('save')}
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-3">
          {failure
            ? <Notice tone="bad">{failure}</Notice>
            : null}
          <GrantsEditor certificates={certificates} value={drafts} onChange={setDrafts} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
