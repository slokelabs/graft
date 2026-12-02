import type { CertificateSummary, HostDetail, IssuedTokenResponse } from '@graft/contract'
import type { FormEvent } from 'react'
import type { GrantDrafts } from './grants-editor'
import {

  CreateHostRequestSchema,

} from '@graft/contract'
import { Server, ShieldCheck, Terminal } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { Breadcrumb } from '@/components/graft/app-shell'
import { Notice, PageHeader, Section } from '@/components/graft/layout'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { apiRequest } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { EnrollmentPanel } from './enrollment-panel'
import { GrantsEditor, grantsFromDrafts } from './grants-editor'

type Created = {
  host: HostDetail
  issued: IssuedTokenResponse | null
}

export function parseLabels(value: string) {
  return [
    ...new Set(
      value
        .split(',')
        .map(label => label.trim())
        .filter(Boolean),
    ),
  ]
}

export function NewHostFlow({
  certificates,
  installChecksum,
}: {
  certificates: CertificateSummary[]
  installChecksum: string | null
}) {
  const t = useTranslations('enroll')
  const canWrite = useCanWrite()
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [name, setName] = useState('')
  const [labels, setLabels] = useState('')
  const [drafts, setDrafts] = useState<GrantDrafts>({})
  const [created, setCreated] = useState<Created | null>(null)
  const [nameMissing, setNameMissing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setFailure(null)
    const parsed = CreateHostRequestSchema.safeParse({
      name: name.trim(),
      labels: parseLabels(labels),
      grants: grantsFromDrafts(drafts),
      issueEnrollmentToken: true,
    })
    if (!parsed.success) {
      setNameMissing(true)
      document.getElementById('host-name')?.focus()
      return
    }
    setNameMissing(false)
    void run(
      () =>
        apiRequest<{ host: HostDetail, enrollmentToken?: IssuedTokenResponse }>(
          '/api/v1/admin/hosts',
          { method: 'POST', body: parsed.data },
        ),
      {
        refresh: false,
        // The plaintext token lives only in this component's state.
        onSuccess: ({ host, enrollmentToken }) =>
          setCreated({ host, issued: enrollmentToken ?? null }),
        onError: error => setFailure(errorMessage(error)),
      },
    )
  }

  if (created) {
    return (
      <div className="flex max-w-3xl flex-col gap-5">
        <Breadcrumb label={created.host.name} />
        <PageHeader
          title={<span className="font-mono">{created.host.name}</span>}
          icon={Server}
          actions={(
            <Button variant="outline" asChild>
              <Link to={`/hosts/${created.host.id}`}>{t('openHost')}</Link>
            </Button>
          )}
        />
        <Section title={t('runTitle')} icon={Terminal}>
          {created.issued
            ? (
                <EnrollmentPanel
                  hostId={created.host.id}
                  issued={created.issued}
                  installChecksum={installChecksum}
                  onReissued={issued => setCreated({ host: created.host, issued })}
                />
              )
            : (
                <Notice tone="warn">{t('noToken')}</Notice>
              )}
        </Section>
      </div>
    )
  }

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader
        title={t('title')}
        icon={Server}
      />
      <form onSubmit={submit} noValidate className="flex flex-col gap-6">
        <Card className="gap-4 p-5">
          <Field
            label={t('name')}
            htmlFor="host-name"
            hint={t('nameHint')}
            error={nameMissing
              ? t('nameRequired')
              : undefined}
          >
            <Input
              id="host-name"
              value={name}
              maxLength={120}
              autoFocus
              spellCheck={false}
              aria-invalid={nameMissing}
              onChange={event => setName(event.target.value)}
              placeholder={t('namePlaceholder')}
              className="font-data"
            />
          </Field>
          <Field label={t('labels')} htmlFor="host-labels" hint={t('labelsHint')}>
            <Input
              id="host-labels"
              value={labels}
              spellCheck={false}
              onChange={event => setLabels(event.target.value)}
            />
          </Field>
        </Card>
        <Section title={t('grants')} icon={ShieldCheck}>
          <p className="text-muted-foreground">{t('grantsHint')}</p>
          <GrantsEditor certificates={certificates} value={drafts} onChange={setDrafts} />
        </Section>
        {failure
          ? <Notice tone="bad">{failure}</Notice>
          : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" asChild>
            <Link to="/hosts">{t('cancel')}</Link>
          </Button>
          <Button type="submit" disabled={pending || !canWrite}>
            {t('submit')}
          </Button>
        </div>
      </form>
    </div>
  )
}
