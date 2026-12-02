import type { DnsProvider, DnsProviderType, UpdateDnsProviderRequest } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { FormEvent } from 'react'
import {
  CreateDnsProviderRequestSchema,
  DnsProviderTypeSchema,
} from '@graft/contract'
import { Cloud, Globe, Terminal, Webhook } from 'lucide-react'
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
import { splitSans } from '@/lib/san'

type CredentialKey
  = | 'apiToken'
    | 'zoneId'
    | 'accessKeyId'
    | 'secretAccessKey'
    | 'hostedZoneId'
    | 'accessKeySecret'
    | 'url'
    | 'secret'

type CredentialField = {
  key: CredentialKey
  secret?: boolean
  optional?: boolean
}

const providerIcons: Record<DnsProviderType, LucideIcon> = {
  cloudflare: Cloud,
  route53: Globe,
  alidns: Globe,
  webhook: Webhook,
  manual: Terminal,
}

const credentialFields: Record<DnsProviderType, CredentialField[]> = {
  cloudflare: [
    { key: 'apiToken', secret: true },
    { key: 'zoneId', optional: true },
  ],
  route53: [
    { key: 'accessKeyId' },
    { key: 'secretAccessKey', secret: true },
    { key: 'hostedZoneId', optional: true },
  ],
  alidns: [
    { key: 'accessKeyId' },
    { key: 'accessKeySecret', secret: true },
  ],
  webhook: [
    { key: 'url' },
    { key: 'secret', secret: true, optional: true },
  ],
  manual: [],
}

export type DnsSheetMode
  = | { kind: 'create' }
    | { kind: 'edit', provider: DnsProvider }
    | { kind: 'credentials', provider: DnsProvider }

export function DnsSheet({ mode, onClose }: { mode: DnsSheetMode, onClose: () => void }) {
  const t = useTranslations('dns.form')
  const typeLabel = useTranslations('providerType')
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const existing = mode.kind === 'create'
    ? null
    : mode.provider
  const [type, setType] = useState<DnsProviderType>(existing?.type ?? 'cloudflare')
  const [name, setName] = useState(existing?.name ?? '')
  const [zones, setZones] = useState(existing?.zones.join(', ') ?? '')
  const [credentials, setCredentials] = useState<Partial<Record<CredentialKey, string>>>({})
  const [invalid, setInvalid] = useState<Set<string>>(() => new Set())
  const [failure, setFailure] = useState<string | null>(null)

  const fields = mode.kind === 'edit'
    ? []
    : credentialFields[type]

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setFailure(null)
    const filled = Object.fromEntries(
      fields.flatMap(({ key }) => {
        const value = credentials[key]?.trim()
        return value
          ? [
              [key, value],
            ]
          : []
      }),
    )
    const missing = new Set<string>(
      fields.filter(field => !field.optional && !filled[field.key]).map(field => field.key),
    )
    if (mode.kind !== 'credentials' && !name.trim())
      missing.add('name')
    setInvalid(missing)
    if (missing.size > 0)
      return

    let request: () => Promise<unknown>
    if (mode.kind === 'create') {
      const body = CreateDnsProviderRequestSchema.parse({
        name: name.trim(),
        type,
        zones: splitSans(zones),
        credentials: filled,
      })
      request = () => apiRequest('/api/v1/admin/dns-providers', { method: 'POST', body })
    }
    else {
      const body: UpdateDnsProviderRequest
        = mode.kind === 'edit'
          ? {
              name: name.trim(),
              zones: splitSans(zones),
            }
          : { credentials: filled }
      request = () =>
        apiRequest(`/api/v1/admin/dns-providers/${mode.provider.id}`, { method: 'PATCH', body })
    }
    void run(request, {
      success: t(mode.kind === 'create'
        ? 'added'
        : 'saved'),
      onSuccess: onClose,
      onError: error => setFailure(errorMessage(error)),
    })
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        side="right"
        title={t(`title.${mode.kind}`)}
        description={
          mode.kind === 'credentials'
            ? t('replaceHint', { name: mode.provider.name })
            : undefined
        }
        footer={(
          <>
            <Button variant="outline" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              form="dns-form"
              disabled={pending || (mode.kind === 'credentials' && fields.length === 0)}
            >
              {t(`submit.${mode.kind}`)}
            </Button>
          </>
        )}
      >
        <form id="dns-form" onSubmit={submit} noValidate className="flex flex-col gap-3">
          {mode.kind === 'credentials'
            ? null
            : (
                <>
                  <Field label={t('type')} htmlFor="dns-type">
                    <Select
                      id="dns-type"
                      value={type}
                      disabled={mode.kind !== 'create'}
                      onValueChange={(value) => {
                        setType(value as DnsProviderType)
                        setCredentials({})
                        setInvalid(new Set())
                      }}
                      options={DnsProviderTypeSchema.options.map((value) => {
                        const Icon = providerIcons[value]
                        return {
                          value,
                          label: (
                            <span className="inline-flex items-center gap-2">
                              <Icon className="size-3.5 shrink-0 text-faint" aria-hidden />
                              {typeLabel(value)}
                            </span>
                          ),
                        }
                      })}
                    />
                  </Field>
                  <Field
                    label={t('name')}
                    htmlFor="dns-name"
                    error={invalid.has('name')
                      ? t('required')
                      : undefined}
                  >
                    <Input
                      id="dns-name"
                      value={name}
                      maxLength={100}
                      aria-invalid={invalid.has('name')}
                      onChange={event => setName(event.target.value)}
                    />
                  </Field>
                  <Field label={t('zones')} htmlFor="dns-zones" hint={t('zonesHint')}>
                    <Input
                      id="dns-zones"
                      value={zones}
                      spellCheck={false}
                      onChange={event => setZones(event.target.value)}
                      placeholder={t('zonesPlaceholder')}
                      className="font-data"
                    />
                  </Field>
                </>
              )}
          {fields.map(field => (
            <Field
              key={field.key}
              htmlFor={`dns-${field.key}`}
              label={
                field.optional
                  ? t('optional', {
                      label: t(`credentials.${field.key}`),
                    })
                  : t(`credentials.${field.key}`)
              }
              error={invalid.has(field.key)
                ? t('required')
                : undefined}
            >
              <Input
                id={`dns-${field.key}`}
                type={field.secret ? 'password' : 'text'}
                autoComplete={field.secret ? 'new-password' : 'off'}
                spellCheck={false}
                aria-invalid={invalid.has(field.key)}
                value={credentials[field.key] ?? ''}
                onChange={event =>
                  setCredentials(previous => ({ ...previous, [field.key]: event.target.value }))}
                className="font-data"
              />
            </Field>
          ))}
          {fields.length > 0
            ? <p className="text-muted-foreground">{t('writeOnly')}</p>
            : null}
          {type === 'manual'
            ? <p className="text-muted-foreground">{t('manual')}</p>
            : null}
          {failure
            ? <Notice tone="bad">{failure}</Notice>
            : null}
        </form>
      </DialogContent>
    </Dialog>
  )
}
