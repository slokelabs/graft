import type { CreateTokenRequest, HostSummary, IssuedTokenResponse, TokenKind, TokenRecord } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  TokenTypeSchema,
} from '@graft/contract'
import { Ban, Code2, KeyRound, Plus, RefreshCw, Server } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { ConfirmDialog } from '@/components/graft/confirm-dialog'
import { EmptyState, Notice } from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { SecretReveal } from '@/components/graft/secret-reveal'
import { useCanWrite } from '@/components/providers/instance'
import { useNow } from '@/components/providers/now'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/misc'
import { Select } from '@/components/ui/select'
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
import { useLeaveGuard } from '@/lib/leave-guard'
import { cn } from '@/lib/utils'
import { EnrollCommands } from './enroll-commands'

export type TokenState = 'active' | 'revoked' | 'spent' | 'expired'

export function tokenState(token: TokenRecord, now: number): TokenState {
  if (token.revokedAt !== null)
    return 'revoked'
  if (token.spentAt !== null)
    return 'spent'
  if (token.expiresAt !== null && token.expiresAt <= now)
    return 'expired'
  return 'active'
}

const tokenTypeStyles: Record<TokenKind, { icon: LucideIcon, tone: string }> = {
  enrollment: { icon: KeyRound, tone: 'border-link/25 bg-link/10 text-link' },
  host: { icon: Server, tone: 'border-border bg-muted/60 text-foreground' },
  api: { icon: Code2, tone: 'border-border bg-card text-muted-foreground' },
}

/** Type pill with an icon so the three token kinds scan at a glance. */
function TokenTypeBadge({ type }: { type: TokenKind }) {
  const t = useTranslations('tokenType')
  const { icon: Icon, tone } = tokenTypeStyles[type]
  return (
    <Badge className={cn('gap-1.5 px-2', tone)}>
      <Icon aria-hidden />
      {t(type)}
    </Badge>
  )
}

type Pending = { action: 'rotate' | 'revoke', token: TokenRecord } | null

type Props = {
  tokens: TokenRecord[]
  hosts: HostSummary[]
  installChecksum: string | null
  /** Limits the table and the create dialog to one host. */
  fixedHostId?: string
  /** Preselected type in the create dialog. */
  defaultType?: TokenKind
  toolbar?: ReactNode
  /** Controlled create dialog; its trigger then lives in the page header. */
  creating?: boolean
  onCreatingChange?: (creating: boolean) => void
}

export function TokensPanel({
  tokens,
  hosts,
  installChecksum,
  fixedHostId,
  defaultType,
  toolbar,
  creating,
  onCreatingChange,
}: Props) {
  const t = useTranslations('tokens')
  const canWrite = useCanWrite()
  const now = useNow()
  const { pending, run } = useAction()
  const [ownCreating, setOwnCreating] = useState(false)
  const [confirm, setConfirm] = useState<Pending>(null)
  const [issued, setIssued] = useState<IssuedTokenResponse | null>(null)
  const controlled = creating !== undefined
  const creatingOpen = creating ?? ownCreating

  const setCreating = (next: boolean) => {
    if (onCreatingChange)
      onCreatingChange(next)
    else
      setOwnCreating(next)
  }

  const act = ({ action, token }: NonNullable<Pending>) =>
    run(
      () =>
        apiRequest<IssuedTokenResponse | { record: TokenRecord }>(
          `/api/v1/admin/tokens/${token.id}/${action}`,
          { method: 'POST' },
        ),
      {
        success: t(action === 'rotate'
          ? 'rotated'
          : 'revoked'),
        onSuccess: (result) => {
          setConfirm(null)
          if ('plaintext' in result)
            setIssued(result)
        },
      },
    )

  const sorted = [...tokens].sort(
    (a, b) =>
      Number(tokenState(a, now) !== 'active') - Number(tokenState(b, now) !== 'active')
      || b.createdAt - a.createdAt,
  )

  // With a controlled dialog the trigger sits in the PageHeader instead.
  const create = canWrite && !controlled
    ? (
        <Button variant={fixedHostId ? 'outline' : 'default'} onClick={() => setCreating(true)}>
          <Plus />
          {t('create')}
        </Button>
      )
    : null

  return (
    <div className="flex flex-col gap-3">
      {toolbar}
      {create}
      {sorted.length === 0
        ? (
            <EmptyState graphic="hosts" message={t('empty')} />
          )
        : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.prefix')}</TableHead>
                  <TableHead>{t('columns.type')}</TableHead>
                  {fixedHostId
                    ? null
                    : <TableHead>{t('columns.host')}</TableHead>}
                  <TableHead>{t('columns.scope')}</TableHead>
                  <TableHead>{t('columns.created')}</TableHead>
                  <TableHead>{t('columns.lastUsed')}</TableHead>
                  <TableHead>{t('columns.expires')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((token) => {
                  const state = tokenState(token, now)
                  const active = state === 'active'
                  return (
                    <TableRow key={token.id} className={cn(!active && 'text-muted-foreground')}>
                      <TableCell className="whitespace-nowrap">
                        <span className="flex items-center gap-2">
                          <KeyRound className="size-3.5 shrink-0 text-faint" aria-hidden />
                          <span className={cn('font-data', state === 'revoked' && 'line-through text-faint')}>
                            {token.prefix}
                            …
                          </span>
                          {active
                            ? null
                            : <Badge>{t(`state.${state}`)}</Badge>}
                          {token.label
                            ? <span className="max-w-36 truncate text-faint">{token.label}</span>
                            : null}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <TokenTypeBadge type={token.type} />
                      </TableCell>
                      {fixedHostId
                        ? null
                        : (
                            <TableCell className="whitespace-nowrap">
                              {token.hostId
                                ? (
                                    <Link
                                      to={`/hosts/${token.hostId}`}
                                      className="inline-flex items-center gap-1.5 font-data hover:underline"
                                    >
                                      <Server className="size-3.5 shrink-0 text-faint" aria-hidden />
                                      {token.hostName ?? token.hostId}
                                    </Link>
                                  )
                                : (
                                    <span className="text-faint">—</span>
                                  )}
                            </TableCell>
                          )}
                      <TableCell className="whitespace-nowrap">
                        <span className="font-data text-muted-foreground">{token.scope}</span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <RelativeTime value={token.createdAt} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <RelativeTime value={token.lastUsedAt} fallback={t('never')} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <RelativeTime value={token.expiresAt} fallback={t('noExpiry')} />
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        {canWrite && active
                          ? (
                              <span className="inline-flex items-center justify-end gap-1">
                                {token.type === 'host'
                                  ? (
                                      <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        title={t('rotate')}
                                        aria-label={t('rotate')}
                                        onClick={() => setConfirm({ action: 'rotate', token })}
                                      >
                                        <RefreshCw aria-hidden />
                                      </Button>
                                    )
                                  : null}
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  className="text-bad hover:bg-bad/10"
                                  title={t('revoke')}
                                  aria-label={t('revoke')}
                                  onClick={() => setConfirm({ action: 'revoke', token })}
                                >
                                  <Ban aria-hidden />
                                </Button>
                              </span>
                            )
                          : null}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={() => setConfirm(null)}
        title={t(confirm?.action === 'rotate'
          ? 'rotateDialog.title'
          : 'revokeDialog.title')}
        description={t(
          confirm?.action === 'rotate'
            ? 'rotateDialog.description'
            : 'revokeDialog.description',
          { prefix: confirm?.token.prefix ?? '' },
        )}
        confirmLabel={t(
          confirm?.action === 'rotate'
            ? 'rotateDialog.confirm'
            : 'revokeDialog.confirm',
        )}
        destructive={confirm?.action === 'revoke'}
        pending={pending}
        onConfirm={() => {
          if (confirm)
            void act(confirm)
        }}
      />
      {creatingOpen
        ? (
            <CreateTokenDialog
              hosts={hosts}
              fixedHostId={fixedHostId}
              defaultType={defaultType}
              onClose={() => setCreating(false)}
              onIssued={(result) => {
                setCreating(false)
                setIssued(result)
              }}
            />
          )
        : null}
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

const expiryChoices = [
  { value: 'default', seconds: undefined },
  { value: 'day', seconds: 86_400 },
  { value: 'month', seconds: 30 * 86_400 },
  { value: 'quarter', seconds: 90 * 86_400 },
  { value: 'year', seconds: 365 * 86_400 },
  { value: 'never', seconds: null },
] as const

type Expiry = (typeof expiryChoices)[number]['value']

function CreateTokenDialog({
  hosts,
  fixedHostId,
  defaultType,
  onClose,
  onIssued,
}: {
  hosts: HostSummary[]
  fixedHostId?: string
  defaultType?: TokenKind
  onClose: () => void
  onIssued: (issued: IssuedTokenResponse) => void
}) {
  const t = useTranslations('tokens.createDialog')
  const typeLabel = useTranslations('tokenType')
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const types = TokenTypeSchema.options.filter(value => !fixedHostId || value !== 'api')
  const [kind, setKind] = useState<TokenKind>(defaultType ?? types[0] ?? 'enrollment')
  const [hostId, setHostId] = useState(fixedHostId ?? '')
  const [label, setLabel] = useState('')
  const [expiry, setExpiry] = useState<Expiry>('default')
  const [failure, setFailure] = useState<string | null>(null)
  const needsHost = kind !== 'api'

  const submit = () => {
    setFailure(null)
    const seconds = expiryChoices.find(choice => choice.value === expiry)?.seconds
    const body: CreateTokenRequest = {
      type: kind,
      hostId: needsHost ? hostId : null,
      label: label.trim() || undefined,
      // Enrollment tokens keep the short server default.
      expiresInSeconds: kind === 'enrollment'
        ? undefined
        : seconds,
    }
    void run(
      () => apiRequest<IssuedTokenResponse>('/api/v1/admin/tokens', { method: 'POST', body }),
      {
        onSuccess: onIssued,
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
      disabled={needsHost && !hostId}
      onConfirm={submit}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('type')} htmlFor="token-type" hint={t(`hint.${kind}`)}>
          <Select
            id="token-type"
            value={kind}
            onValueChange={value => setKind(value as TokenKind)}
            options={types.map(value => ({
              value,
              label: typeLabel(value),
            }))}
          />
        </Field>
        {needsHost && !fixedHostId
          ? (
              <Field label={t('host')} htmlFor="token-host">
                <Select
                  id="token-host"
                  value={hostId}
                  onValueChange={setHostId}
                  placeholder={hosts.length
                    ? t('hostPlaceholder')
                    : t('noHosts')}
                  disabled={hosts.length === 0}
                  options={hosts.map(host => ({ value: host.id, label: host.name }))}
                />
              </Field>
            )
          : null}
        <Field label={t('label')} htmlFor="token-label">
          <Input
            id="token-label"
            value={label}
            maxLength={120}
            onChange={event => setLabel(event.target.value)}
          />
        </Field>
        {kind === 'enrollment'
          ? null
          : (
              <Field label={t('expiry')} htmlFor="token-expiry">
                <Select
                  id="token-expiry"
                  value={expiry}
                  onValueChange={value => setExpiry(value as Expiry)}
                  options={expiryChoices.map(({ value }) => ({
                    value,
                    label: t(`expires.${value}`),
                  }))}
                />
              </Field>
            )}
        {failure
          ? <Notice tone="bad">{failure}</Notice>
          : null}
      </div>
    </ConfirmDialog>
  )
}

/** Shows the plaintext exactly once; closing before copying asks for confirmation. */
export function IssuedTokenDialog({
  issued,
  installChecksum,
  onClose,
}: {
  issued: IssuedTokenResponse
  installChecksum: string | null
  onClose: () => void
}) {
  const t = useTranslations('tokens.issued')
  const [copied, setCopied] = useState(false)
  useLeaveGuard(copied
    ? null
    : t('leaveWarning'))

  const close = () => {
    // eslint-disable-next-line no-alert
    if (copied || window.confirm(t('leaveWarning')))
      onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open)
          close()
      }}
    >
      <DialogContent
        title={t('title')}
        className="max-w-2xl"
        onInteractOutside={event => event.preventDefault()}
        footer={<Button onClick={close}>{t('done')}</Button>}
      >
        <div className="flex flex-col gap-4">
          <SecretReveal
            value={issued.plaintext}
            notice={t(issued.record.type === 'enrollment'
              ? 'enrollmentNotice'
              : 'notice')}
            onCopied={() => setCopied(true)}
          />
          {issued.record.type === 'enrollment'
            ? (
                <EnrollCommands
                  token={issued.plaintext}
                  installChecksum={installChecksum}
                  onCopied={() => setCopied(true)}
                />
              )
            : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
