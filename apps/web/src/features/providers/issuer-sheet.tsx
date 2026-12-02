import type { IssuerKind } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { FormEvent } from 'react'
import {
  CreateIssuerRequestSchema,
  IssuerKindSchema,
} from '@graft/contract'
import { BadgeCheck, KeyRound, Lock, Shield } from 'lucide-react'
import { useState } from 'react'
import { useTranslations } from 'use-intl'
import { Notice } from '@/components/graft/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { apiRequest } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'

type FieldName = 'name' | 'directoryUrl' | 'email' | 'eabKid' | 'eabHmacKey' | 'caValidityDays'

function fieldsFor(kind: IssuerKind): FieldName[] {
  switch (kind) {
    case 'local_ca':
      return ['name', 'caValidityDays']
    case 'letsencrypt_prod':
    case 'letsencrypt_staging':
      return ['name', 'email']
    case 'zerossl':
      return [
        'name',
        'email',
        'eabKid',
        'eabHmacKey',
      ]
    case 'custom_acme':
      return [
        'name',
        'directoryUrl',
        'email',
        'eabKid',
        'eabHmacKey',
      ]
  }
}

const required: Record<IssuerKind, FieldName[]> = {
  local_ca: ['name'],
  letsencrypt_prod: ['name', 'email'],
  letsencrypt_staging: ['name', 'email'],
  zerossl: [
    'name',
    'email',
    'eabKid',
    'eabHmacKey',
  ],
  custom_acme: ['name', 'directoryUrl'],
}

const kindIcons: Record<IssuerKind, LucideIcon> = {
  local_ca: Shield,
  letsencrypt_prod: BadgeCheck,
  letsencrypt_staging: Lock,
  zerossl: KeyRound,
  custom_acme: KeyRound,
}

const inputType: Record<FieldName, string> = {
  name: 'text',
  directoryUrl: 'url',
  email: 'email',
  eabKid: 'text',
  eabHmacKey: 'password',
  caValidityDays: 'number',
}

export function IssuerSheet({ onClose }: { onClose: () => void }) {
  const t = useTranslations('issuers.form')
  const kindLabel = useTranslations('issuerKind')
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [kind, setKind] = useState<IssuerKind>('letsencrypt_prod')
  const [values, setValues] = useState<Partial<Record<FieldName, string>>>({
    caValidityDays: '3650',
  })
  const [invalid, setInvalid] = useState<Set<string>>(() => new Set())
  const [failure, setFailure] = useState<string | null>(null)
  const fields = fieldsFor(kind)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setFailure(null)
    const body: Record<string, unknown> = { kind }
    for (const field of fields) {
      const value = values[field]?.trim()
      if (value) {
        body[field] = field === 'caValidityDays'
          ? Number(value)
          : value
      }
    }
    const missing = required[kind].filter(field => body[field] === undefined)
    const parsed = CreateIssuerRequestSchema.safeParse(body)
    if (missing.length > 0 || !parsed.success) {
      setInvalid(
        new Set([
          ...missing,
          ...(parsed.success
            ? []
            : parsed.error.issues.map(issue => String(issue.path[0]))),
        ]),
      )
      return
    }
    setInvalid(new Set())
    void run(() => apiRequest('/api/v1/admin/issuers', { method: 'POST', body: parsed.data }), {
      success: t('done'),
      onSuccess: onClose,
      onError: error => setFailure(errorMessage(error)),
    })
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        side="right"
        title={t('title')}
        footer={(
          <>
            <Button variant="outline" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button type="submit" form="issuer-form" disabled={pending}>
              {t('submit')}
            </Button>
          </>
        )}
      >
        <form id="issuer-form" onSubmit={submit} noValidate className="flex flex-col gap-3">
          <Field label={t('kind')} htmlFor="issuer-kind" hint={t(`kindHint.${kind}`)}>
            <Select
              id="issuer-kind"
              value={kind}
              onValueChange={(value) => {
                setKind(value as IssuerKind)
                setInvalid(new Set())
              }}
              options={IssuerKindSchema.options.map((value) => {
                const Icon = kindIcons[value]
                return {
                  value,
                  label: (
                    <span className="inline-flex items-center gap-2">
                      <Icon className="size-3.5 shrink-0 text-faint" aria-hidden />
                      {kindLabel(value)}
                    </span>
                  ),
                }
              })}
            />
          </Field>
          {fields.map(field => (
            <Field
              key={field}
              htmlFor={`issuer-${field}`}
              label={
                required[kind].includes(field) || field === 'caValidityDays'
                  ? t(`fields.${field}`)
                  : t('optional', {
                      label: t(`fields.${field}`),
                    })
              }
              error={invalid.has(field)
                ? t(`errors.${field}`)
                : undefined}
            >
              <Input
                id={`issuer-${field}`}
                type={inputType[field]}
                autoComplete={field === 'eabHmacKey'
                  ? 'new-password'
                  : 'off'}
                spellCheck={false}
                min={field === 'caValidityDays'
                  ? 30
                  : undefined}
                max={field === 'caValidityDays'
                  ? 3650
                  : undefined}
                aria-invalid={invalid.has(field)}
                value={values[field] ?? ''}
                onChange={event =>
                  setValues(previous => ({ ...previous, [field]: event.target.value }))}
                className={field === 'name'
                  ? undefined
                  : 'font-data'}
              />
            </Field>
          ))}
          {failure
            ? <Notice tone="bad">{failure}</Notice>
            : null}
        </form>
      </DialogContent>
    </Dialog>
  )
}
