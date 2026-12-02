import type { CertificateDetail, ChallengeType, DnsProvider, HostSummary, Issuer, KeyType } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { FormEvent, ReactNode } from 'react'
import {
  CreateCertificateRequestSchema,
  hasWildcardSan,
  KeyTypeSchema,
} from '@graft/contract'
import {
  Globe,
  KeyRound,
  Landmark,
  Network,
  Server,
  ShieldPlus,
  Waypoints,
} from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslations } from 'use-intl'
import { ChallengeBadge, IconBox, IssuerBadge, PlatformBadge } from '@/components/graft/graphics'
import { Notice, PageHeader } from '@/components/graft/layout'
import { SyncBadge } from '@/components/graft/status-badge'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { apiRequest } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { matchDnsProvider, validateSan, zoneContains } from '@/lib/san'
import { cn } from '@/lib/utils'
import { SanInput } from './san-input'

type Props = {
  issuers: Issuer[]
  providers: DnsProvider[]
  hosts: HostSummary[]
}

function Step({
  title,
  icon: Icon,
  children,
}: {
  title: string
  icon: LucideIcon
  children: ReactNode
}) {
  return (
    <fieldset className="flex flex-col gap-3.5 border-b border-border p-5 last:border-b-0">
      <legend className="float-left mb-1 flex w-full items-center gap-2 text-sm font-semibold">
        <Icon className="size-4 shrink-0 text-faint" aria-hidden />
        {title}
      </legend>
      {children}
    </fieldset>
  )
}

export function RequestForm({ issuers, providers, hosts }: Props) {
  const t = useTranslations('request')
  const keyTypes = useTranslations('keyType')
  const challenges = useTranslations('challenge')
  const navigate = useNavigate()
  const canWrite = useCanWrite()
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()

  const [sans, setSans] = useState<string[]>([])
  const [name, setName] = useState('')
  const [issuerId, setIssuerId] = useState(issuers.length === 1
    ? (issuers[0]?.id ?? '')
    : '')
  const [acmeChallenge, setAcmeChallenge] = useState<'dns-01' | 'http-01'>('dns-01')
  const [providerChoice, setProviderChoice] = useState<string | null>(null)
  const [keyType, setKeyType] = useState<KeyType>('ec-p256')
  const [validityDays, setValidityDays] = useState('90')
  const [autoRenew, setAutoRenew] = useState(true)
  const [issueImmediately, setIssueImmediately] = useState(true)
  const [hostIds, setHostIds] = useState<Set<string>>(() => new Set())
  const [attempted, setAttempted] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  const issuer = issuers.find(item => item.id === issuerId)
  const local = issuer?.kind === 'local_ca'
  const wildcard = hasWildcardSan(sans)
  // A wildcard can only be validated over DNS, whatever was selected before.
  const challenge: ChallengeType = local
    ? 'local'
    : wildcard ? 'dns-01' : acmeChallenge

  const matched = matchDnsProvider(providers, sans)
  const providerId = providerChoice ?? matched?.id ?? ''
  const provider = providers.find(item => item.id === providerId)
  const uncovered
    = challenge === 'dns-01' && provider && provider.zones.length > 0
      ? sans.filter(san => !provider.zones.some(zone => zoneContains(zone, san)))
      : []

  const days = Number(validityDays)
  const errors = {
    names:
      sans.length === 0
        ? t('errors.namesRequired')
        : sans.some(san => validateSan(san, local) !== null)
          ? t('errors.namesInvalid')
          : null,
    issuer: issuer
      ? null
      : t('errors.issuer'),
    provider: challenge === 'dns-01' && !provider
      ? t('errors.provider')
      : null,
    validity: local && !(Number.isInteger(days) && days >= 1 && days <= 825)
      ? t('errors.validity')
      : null,
  }
  const shown = (key: keyof typeof errors) => (attempted ? errors[key] : null)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setAttempted(true)
    setFailure(null)
    if (Object.values(errors).some(Boolean))
      return
    const parsed = CreateCertificateRequestSchema.safeParse({
      name: name.trim() || undefined,
      subjectAltNames: sans,
      issuerId,
      dnsProviderId: challenge === 'dns-01'
        ? providerId
        : null,
      challengeType: challenge,
      keyType,
      validityDays: local ? days : 90,
      autoRenew,
      hostIds: [...hostIds],
      issueImmediately,
    })
    if (!parsed.success) {
      setFailure(parsed.error.issues.map(issue => issue.message).join('. '))
      return
    }
    void run(
      () =>
        apiRequest<{ certificate: CertificateDetail }>('/api/v1/admin/certificates', {
          method: 'POST',
          body: parsed.data,
        }),
      {
        success: t(issueImmediately ? 'requested' : 'saved'),
        refresh: false,
        onSuccess: ({ certificate }) => navigate(`/certificates/${certificate.id}`),
        onError: error => setFailure(errorMessage(error)),
      },
    )
  }

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={t('title')} icon={ShieldPlus} />
      {issuers.length === 0
        ? (
            <Notice tone="warn">
              {t('noIssuers')}
              {' '}
              <Link to="/providers/issuers" className="text-link underline">
                {t('addIssuer')}
              </Link>
            </Notice>
          )
        : null}
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Card>
          <Step title={t('names.title')} icon={Globe}>
            <Field
              label={t('names.label')}
              htmlFor="sans"
              hint={t('names.hint')}
              error={shown('names')}
            >
              <SanInput
                id="sans"
                value={sans}
                onChange={setSans}
                local={local}
                invalid={Boolean(shown('names'))}
              />
            </Field>
            <Field label={t('displayName')} htmlFor="name" hint={t('displayNameHint')}>
              <Input
                id="name"
                value={name}
                maxLength={120}
                onChange={event => setName(event.target.value)}
                placeholder={sans[0] ?? ''}
                className="h-9"
              />
            </Field>
          </Step>

          <Step title={t('issuer.title')} icon={Landmark}>
            <Field label={t('issuer.label')} htmlFor="issuer" error={shown('issuer')}>
              <Select
                id="issuer"
                value={issuerId}
                onValueChange={setIssuerId}
                placeholder={t('issuer.placeholder')}
                aria-invalid={Boolean(shown('issuer'))}
                className="h-9"
                options={issuers.map(item => ({
                  value: item.id,
                  label: (
                    <span className="inline-flex items-center gap-2 whitespace-nowrap">
                      <span>{item.name}</span>
                      <IssuerBadge environment={item.environment} />
                    </span>
                  ),
                }))}
              />
            </Field>
            {issuer?.environment === 'staging'
              ? (
                  <Notice tone="warn">{t('issuer.staging')}</Notice>
                )
              : null}
          </Step>

          <Step title={t('challenge.title')} icon={Waypoints}>
            {local
              ? (
                  <div className="flex flex-wrap items-center gap-2.5 rounded-md border border-border bg-muted/40 px-3.5 py-2.5 text-muted-foreground">
                    <ChallengeBadge type="local" />
                    <span>{t('challenge.local')}</span>
                  </div>
                )
              : (
                  <div
                    role="radiogroup"
                    aria-label={t('challenge.title')}
                    className="grid gap-2.5 sm:grid-cols-2"
                  >
                    {(['dns-01', 'http-01'] as const).map((option) => {
                      const disabled = option === 'http-01' && wildcard
                      const selected = challenge === option
                      const Icon = option === 'dns-01'
                        ? Globe
                        : Network
                      return (
                        <label
                          key={option}
                          className={cn(
                            'flex items-start gap-3 rounded-lg border p-3 transition-colors',
                            disabled
                              ? 'cursor-not-allowed border-border bg-muted/30 opacity-60'
                              : selected
                                ? 'cursor-pointer border-border-strong bg-muted/50 shadow-xs'
                                : 'cursor-pointer border-border bg-card hover:border-border-strong',
                          )}
                        >
                          <input
                            type="radio"
                            name="challenge"
                            value={option}
                            checked={selected}
                            disabled={disabled}
                            onChange={() => setAcmeChallenge(option)}
                            className="mt-1 accent-(--fg)"
                          />
                          <IconBox
                            icon={Icon}
                            tone={selected ? 'plain' : 'neutral'}
                            size="sm"
                            className="mt-0.5"
                          />
                          <span className="min-w-0 flex-1">
                            <span className={cn('block font-medium', disabled && 'text-faint')}>
                              {challenges(option)}
                            </span>
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              {disabled
                                ? t('challenge.wildcard')
                                : t(option === 'dns-01'
                                    ? 'challenge.dnsHint'
                                    : 'challenge.httpHint')}
                            </span>
                          </span>
                        </label>
                      )
                    })}
                  </div>
                )}
            {challenge === 'dns-01'
              ? (
                  <Field
                    label={t('provider.label')}
                    htmlFor="provider"
                    error={shown('provider')}
                    hint={
                      providers.length === 0
                        ? (
                            <Link to="/providers/dns" className="text-link underline">
                              {t('provider.add')}
                            </Link>
                          )
                        : providerChoice === null && matched
                          ? (
                              t('provider.matched')
                            )
                          : undefined
                    }
                  >
                    <Select
                      id="provider"
                      value={providerId}
                      onValueChange={setProviderChoice}
                      placeholder={t('provider.placeholder')}
                      disabled={providers.length === 0}
                      aria-invalid={Boolean(shown('provider'))}
                      className="h-9"
                      options={providers.map(item => ({
                        value: item.id,
                        label: (
                          <span className="inline-flex items-center gap-2 whitespace-nowrap">
                            <span>{item.name}</span>
                            {item.zones.length > 0
                              ? <span className="font-data text-xs text-faint">{item.zones.join(', ')}</span>
                              : null}
                          </span>
                        ),
                      }))}
                    />
                  </Field>
                )
              : null}
            {uncovered.length > 0
              ? (
                  <Notice tone="warn">
                    {t('provider.uncovered', {
                      names: uncovered.join(', '),
                    })}
                  </Notice>
                )
              : null}
            {provider?.type === 'manual' && challenge === 'dns-01'
              ? (
                  <Notice>{t('provider.manual')}</Notice>
                )
              : null}
          </Step>

          <Step title={t('options.title')} icon={KeyRound}>
            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field label={t('options.keyType')} htmlFor="keyType">
                <Select
                  id="keyType"
                  value={keyType}
                  onValueChange={value => setKeyType(value as KeyType)}
                  className="h-9"
                  options={KeyTypeSchema.options.map(value => ({
                    value,
                    label: keyTypes(value),
                  }))}
                />
              </Field>
              {local
                ? (
                    <Field
                      label={t('options.validity')}
                      htmlFor="validity"
                      hint={t('options.validityHint')}
                      error={shown('validity')}
                    >
                      <Input
                        id="validity"
                        type="number"
                        min={1}
                        max={825}
                        value={validityDays}
                        onChange={event => setValidityDays(event.target.value)}
                        aria-invalid={Boolean(shown('validity'))}
                        className="h-9 font-data"
                      />
                    </Field>
                  )
                : null}
            </div>
            <div className="flex flex-col gap-2 pt-1">
              <label className="flex min-h-8 cursor-pointer items-center gap-2.5">
                <Switch checked={autoRenew} onCheckedChange={setAutoRenew} />
                <span>{t('options.autoRenew')}</span>
              </label>
              <label className="flex min-h-8 cursor-pointer items-center gap-2.5">
                <Switch checked={issueImmediately} onCheckedChange={setIssueImmediately} />
                <span>{t('options.issueNow')}</span>
              </label>
            </div>
          </Step>

          <Step title={t('hosts.title')} icon={Server}>
            <p className="text-muted-foreground">{t('hosts.hint')}</p>
            {hosts.length === 0
              ? (
                  <p className="text-faint">{t('hosts.empty')}</p>
                )
              : (
                  <ul className="max-h-64 overflow-y-auto rounded-md border border-border">
                    {hosts.map(host => (
                      <li key={host.id} className="border-b border-border last:border-b-0">
                        <label className="flex h-11 cursor-pointer items-center gap-3 px-4 hover:bg-muted/60">
                          <Checkbox
                            checked={hostIds.has(host.id)}
                            onCheckedChange={checked =>
                              setHostIds((previous) => {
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
          </Step>
        </Card>
        {failure
          ? <Notice tone="bad">{failure}</Notice>
          : null}
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" asChild>
            <Link to="/certificates">{t('cancel')}</Link>
          </Button>
          <Button type="submit" disabled={pending || !canWrite}>
            {t(issueImmediately ? 'submit' : 'save')}
          </Button>
        </div>
      </form>
    </div>
  )
}
