import type { CertificateSummary, HostGrantInput, HostGrantView } from '@graft/contract'
import { useId, useState } from 'react'
import { useTranslations } from 'use-intl'
import { CertificateRowStatus } from '@/components/graft/status-badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'

/** Editable form of a grant, keyed by certificate in `GrantDrafts`. */
export type GrantDraft = {
  pinnedVersionId: string | null
}

export type GrantDrafts = Record<string, GrantDraft>

const emptyDraft: GrantDraft = { pinnedVersionId: null }

export function draftsFromGrants(grants: HostGrantView[]): GrantDrafts {
  return Object.fromEntries(
    grants.map(grant => [
      grant.certificateId,
      { pinnedVersionId: grant.pinnedVersionId },
    ]),
  )
}

export function grantsFromDrafts(drafts: GrantDrafts): HostGrantInput[] {
  return Object.entries(drafts).map(([certificateId, draft]) => ({
    certificateId,
    pinnedVersionId: draft.pinnedVersionId,
  }))
}

type Props = {
  certificates: CertificateSummary[]
  value: GrantDrafts
  onChange: (value: GrantDrafts) => void
}

export function GrantsEditor({ certificates, value, onChange }: Props) {
  const t = useTranslations('grants')
  const id = useId()
  const [query, setQuery] = useState('')

  if (certificates.length === 0)
    return <p className="text-faint">{t('empty')}</p>

  const needle = query.trim().toLowerCase()
  const visible = certificates.filter(
    certificate =>
      !needle
      || [certificate.name, ...certificate.subjectAltNames].some(name =>
        name.toLowerCase().includes(needle),
      ),
  )

  const unpin = (certificateId: string) =>
    onChange({
      ...value,
      [certificateId]: { pinnedVersionId: null },
    })

  const toggle = (certificateId: string, checked: boolean) => {
    const next = { ...value }
    if (checked)
      next[certificateId] = emptyDraft
    else delete next[certificateId]
    onChange(next)
  }

  return (
    <div className="flex flex-col gap-2">
      {certificates.length > 8
        ? (
            <Input
              type="search"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder={t('search')}
              aria-label={t('search')}
            />
          )
        : null}
      <ul className="overflow-hidden rounded-lg border border-border bg-card">
        {visible.map((certificate) => {
          const draft = value[certificate.id]
          const checkboxId = `${id}-${certificate.id}`
          return (
            <li key={certificate.id} className="border-b border-border last:border-b-0">
              <label
                htmlFor={checkboxId}
                className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-1.5 hover:bg-muted/60"
              >
                <Checkbox
                  id={checkboxId}
                  checked={Boolean(draft)}
                  onCheckedChange={checked => toggle(certificate.id, checked === true)}
                />
                <span className="min-w-0 flex-1 truncate font-data">{certificate.commonName}</span>
                <CertificateRowStatus
                  validity={certificate.validity}
                  operation={certificate.operation}
                />
              </label>
              {draft?.pinnedVersionId
                ? (
                    <p className="flex flex-wrap items-center gap-2 border-t border-border py-4 pr-4 pl-11 text-muted-foreground">
                      {t('pinned')}
                      <span className="font-data">{draft.pinnedVersionId}</span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => unpin(certificate.id)}
                      >
                        {t('unpin')}
                      </Button>
                    </p>
                  )
                : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
