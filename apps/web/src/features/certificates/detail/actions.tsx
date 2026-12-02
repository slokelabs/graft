import type { CertificateDetail, HostSummary, RevokeCertificateRequest } from '@graft/contract'
import {

  RevokeCertificateRequestSchema,
} from '@graft/contract'
import { Ban, Download, MoreHorizontal, RefreshCw, Server, Terminal, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useTranslations } from 'use-intl'
import { ConfirmDialog } from '@/components/graft/confirm-dialog'
import { PlatformBadge } from '@/components/graft/graphics'
import { Notice } from '@/components/graft/layout'
import { SyncBadge } from '@/components/graft/status-badge'
import { useCanWrite, useInstance } from '@/components/providers/instance'
import { useNow } from '@/components/providers/now'
import { useRefresh } from '@/components/providers/refresh'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { apiRequest, ApiRequestError } from '@/lib/api-client'
import { copyText } from '@/lib/clipboard'
import { bundleRequestCommand, PULL_COMMAND } from '@/lib/commands'
import { formatCountdown } from '@/lib/format'
import { useAction, useCountdown, useErrorMessage } from '@/lib/hooks'

type DialogName = 'revoke' | 'delete' | 'hosts' | null

const reasons = RevokeCertificateRequestSchema.shape.reason.removeDefault().options

type Props = {
  certificate: CertificateDetail
  hosts: HostSummary[]
}

export function CertificateActions({ certificate, hosts }: Props) {
  const t = useTranslations('certificate.actions')
  const navigate = useNavigate()
  const refresh = useRefresh()
  const canWrite = useCanWrite()
  const { publicUrl } = useInstance()
  const now = useNow()
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [dialog, setDialog] = useState<DialogName>(null)
  const [retryUntil, setRetryUntil] = useState<number | null>(null)
  const wait = useCountdown(retryUntil)
  const base = `/api/v1/admin/certificates/${certificate.id}`

  const { lastError } = certificate
  const rateLimitedUntil
    = lastError?.acmeType?.endsWith('rateLimited') && (lastError.nextRetryAt ?? 0) > now
      ? lastError.nextRetryAt
      : null

  const blockedReason = !canWrite
    ? t('blocked.readOnly')
    : certificate.operation === 'pending'
      ? t('blocked.pending')
      : wait > 0
        ? t('blocked.retryAfter', {
            time: formatCountdown(wait * 1000),
          })
        : rateLimitedUntil
          ? t('blocked.rateLimited', {
              time: formatCountdown(rateLimitedUntil - now),
            })
          : null

  const renew = () =>
    run(() => apiRequest(`${base}/renew`, { method: 'POST' }), {
      success: t('renewStarted'),
      onError: (error) => {
        if (error instanceof ApiRequestError && error.retryAfter) {
          setRetryUntil(Date.now() + error.retryAfter * 1000)
        }
        toast.error(errorMessage(error))
        refresh()
      },
    })

  const copy = async (command: string) => {
    toast((await copyText(command))
      ? t('copied')
      : t('copyManually', { command }))
  }

  const close = () => setDialog(null)

  return (
    <>
      <div className="flex flex-col items-end gap-1">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            onClick={renew}
            disabled={pending || blockedReason !== null}
            aria-describedby={blockedReason ? 'renew-blocked' : undefined}
          >
            <RefreshCw className={pending ? 'animate-spin' : undefined} />
            {t(certificate.activeVersion ? 'renew' : 'issue')}
          </Button>
          <Button variant="outline" onClick={() => copy(PULL_COMMAND)}>
            <Terminal />
            {t('copyPull')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" aria-label={t('more')}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {certificate.activeVersion
                ? (
                    <DropdownMenuItem asChild>
                      <a href={`${base}/fullchain.pem`} download>
                        <Download />
                        {t('downloadFullchain')}
                      </a>
                    </DropdownMenuItem>
                  )
                : null}
              <DropdownMenuItem
                onSelect={() => copy(bundleRequestCommand(publicUrl, certificate.id))}
              >
                <Terminal />
                {t('copyApiRequest')}
              </DropdownMenuItem>
              {canWrite
                ? (
                    <>
                      <DropdownMenuItem onSelect={() => setDialog('hosts')}>
                        <Server />
                        {t('manageHosts')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        destructive
                        disabled={!certificate.activeVersion || certificate.validity === 'revoked'}
                        onSelect={() => setDialog('revoke')}
                      >
                        <Ban />
                        {t('revoke')}
                      </DropdownMenuItem>
                      <DropdownMenuItem destructive onSelect={() => setDialog('delete')}>
                        <Trash2 />
                        {t('delete')}
                      </DropdownMenuItem>
                    </>
                  )
                : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {blockedReason
          ? (
              <p id="renew-blocked" className="text-muted-foreground">
                {blockedReason}
              </p>
            )
          : null}
      </div>

      {dialog === 'revoke'
        ? <RevokeDialog certificate={certificate} onClose={close} />
        : null}
      {dialog === 'hosts'
        ? (
            <HostsDialog certificate={certificate} hosts={hosts} onClose={close} />
          )
        : null}
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={close}
        title={t('deleteDialog.title')}
        description={t('deleteDialog.description', {
          name: certificate.commonName,
          count: certificate.hosts.length,
        })}
        confirmLabel={t('deleteDialog.confirm')}
        destructive
        pending={pending}
        onConfirm={() =>
          run(() => apiRequest(base, { method: 'DELETE' }), {
            success: t('deleted'),
            refresh: false,
            onSuccess: () => navigate('/certificates'),
          })}
      />
    </>
  )
}

function RevokeDialog({
  certificate,
  onClose,
}: {
  certificate: CertificateDetail
  onClose: () => void
}) {
  const t = useTranslations('certificate.actions.revokeDialog')
  const reasonLabel = useTranslations('revokeReason')
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [reason, setReason] = useState<RevokeCertificateRequest['reason']>('unspecified')
  const [confirm, setConfirm] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const matches = confirm.trim().toLowerCase() === certificate.commonName.toLowerCase()

  const submit = () => {
    if (!matches)
      return
    setFailure(null)
    void run(
      () =>
        apiRequest(`/api/v1/admin/certificates/${certificate.id}/revoke`, {
          method: 'POST',
          body: { confirmDomain: certificate.commonName, reason },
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
      description={t('description', { count: certificate.hosts.length })}
      confirmLabel={t('confirm')}
      destructive
      pending={pending}
      disabled={!matches}
      onConfirm={submit}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Field label={t('reason')} htmlFor="reason">
          <Select
            id="reason"
            value={reason}
            onValueChange={value => setReason(value as RevokeCertificateRequest['reason'])}
            options={reasons.map(value => ({
              value,
              label: reasonLabel(value),
            }))}
          />
        </Field>
        <Field
          label={t.rich('type', {
            domain: certificate.commonName,
            mono: chunks => <span className="font-data select-all">{chunks}</span>,
          })}
          htmlFor="confirm-domain"
        >
          <Input
            id="confirm-domain"
            value={confirm}
            onChange={event => setConfirm(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="font-data"
          />
        </Field>
        {failure
          ? <Notice tone="bad">{failure}</Notice>
          : null}
      </form>
    </ConfirmDialog>
  )
}

function HostsDialog({
  certificate,
  hosts,
  onClose,
}: Props & {
  onClose: () => void
}) {
  const t = useTranslations('certificate.actions.hostsDialog')
  const { pending, run } = useAction()
  const [selected, setSelected] = useState(
    () => new Set(certificate.hosts.map(host => host.hostId)),
  )

  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('title')}
      description={t('description')}
      confirmLabel={t('confirm')}
      pending={pending}
      onConfirm={() =>
        run(
          () =>
            apiRequest(`/api/v1/admin/certificates/${certificate.id}/hosts`, {
              method: 'PUT',
              body: {
                hostIds: [...selected],
              },
            }),
          {
            success: t('done'),
            onSuccess: onClose,
          },
        )}
    >
      {hosts.length === 0
        ? (
            <p className="text-muted-foreground">{t('empty')}</p>
          )
        : (
            <ul className="rounded-md border border-border">
              {hosts.map(host => (
                <li key={host.id} className="border-b border-border last:border-b-0">
                  <label className="flex h-11 cursor-pointer items-center gap-3 px-4 hover:bg-muted/60">
                    <Checkbox
                      checked={selected.has(host.id)}
                      onCheckedChange={checked =>
                        setSelected((previous) => {
                          const next = new Set(previous)
                          if (checked === true)
                            next.add(host.id)
                          else next.delete(host.id)
                          return next
                        })}
                    />
                    <span className="min-w-0 flex-1 truncate font-data">{host.name}</span>
                    {host.platform
                      ? <PlatformBadge platform={host.platform} arch={host.arch} />
                      : null}
                    <SyncBadge state={host.syncState} />
                  </label>
                </li>
              ))}
            </ul>
          )}
    </ConfirmDialog>
  )
}
