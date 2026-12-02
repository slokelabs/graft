import type { CertificateSummary } from '@graft/contract'
import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { ConfirmDialog } from '@/components/graft/confirm-dialog'
import { Notice } from '@/components/graft/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { apiRequest, ApiRequestError } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'

export type Dependent = { id: string | null, label: string }

export function dependentsOf(certificates: CertificateSummary[]): Dependent[] {
  return certificates.map(certificate => ({ id: certificate.id, label: certificate.commonName }))
}

/** Accepts the shapes a server may reasonably return in `details.dependents`. */
function readDependents(details: unknown): Dependent[] {
  const list = (details as { dependents?: unknown } | undefined)?.dependents
  if (!Array.isArray(list))
    return []
  return list.flatMap((entry): Dependent[] => {
    if (typeof entry === 'string') {
      return [
        { id: null, label: entry },
      ]
    }
    if (!entry || typeof entry !== 'object')
      return []
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string'
      ? record.id
      : null
    const label = [record.commonName, record.name, record.id].find(v => typeof v === 'string')
    return label
      ? [
          { id, label: label as string },
        ]
      : []
  })
}

type Props = {
  endpoint: string
  name: string
  dependentCount: number
  dependents: Dependent[]
  onClose: () => void
}

/** Confirms a deletion, or explains what still depends on the record. */
export function DeleteDialog({ endpoint, name, dependentCount, dependents, onClose }: Props) {
  const t = useTranslations('providers.delete')
  const common = useTranslations('common')
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [reported, setReported] = useState<Dependent[] | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const blocked = reported !== null || dependentCount > 0

  if (blocked) {
    const list = reported?.length ? reported : dependents
    return (
      <Dialog open onOpenChange={onClose}>
        <DialogContent
          title={t('blockedTitle', { name })}
          description={t('blockedDescription', { count: list.length || dependentCount })}
          footer={(
            <Button variant="outline" onClick={onClose}>
              {common('close')}
            </Button>
          )}
        >
          <ul className="rounded-md border border-border">
            {list.map(dependent => (
              <li
                key={dependent.id ?? dependent.label}
                className="border-b border-border px-3 py-1.5 font-data last:border-b-0"
              >
                {dependent.id?.startsWith('cert_')
                  ? (
                      <Link
                        to={`/certificates/${dependent.id}`}
                        className="text-link hover:underline"
                      >
                        {dependent.label}
                      </Link>
                    )
                  : (
                      dependent.label
                    )}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('title', { name })}
      description={t('description')}
      confirmLabel={t('confirm')}
      destructive
      pending={pending}
      onConfirm={() =>
        run(() => apiRequest(endpoint, { method: 'DELETE' }), {
          success: t('done'),
          onSuccess: onClose,
          onError: (error) => {
            if (error instanceof ApiRequestError && error.status === 409) {
              setReported(readDependents(error.details))
            }
            else {
              setFailure(errorMessage(error))
            }
          },
        })}
    >
      {failure
        ? <Notice tone="bad">{failure}</Notice>
        : null}
    </ConfirmDialog>
  )
}
