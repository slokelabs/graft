import type { FormEvent } from 'react'
import { Code2, KeyRound, UserRound } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { Notice, PropertyList, Section } from '@/components/graft/layout'
import { useInstance } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { apiRequest } from '@/lib/api-client'
import { useAction, useErrorMessage } from '@/lib/hooks'
import { useLeaveGuard } from '@/lib/leave-guard'

const empty = { current: '', next: '', repeat: '' }
const fields = [
  { key: 'current', autoComplete: 'current-password' },
  { key: 'next', autoComplete: 'new-password' },
  { key: 'repeat', autoComplete: 'new-password' },
] as const

function PasswordForm() {
  const t = useTranslations('settings.access.password')
  const settings = useTranslations('settings')
  const { user } = useInstance()
  const errorMessage = useErrorMessage()
  const { pending, run } = useAction()
  const [values, setValues] = useState(empty)
  const [attempted, setAttempted] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const dirty = Object.values(values).some(Boolean)

  useLeaveGuard(dirty
    ? settings('unsavedWarning')
    : null)

  const errors = {
    current: values.current
      ? null
      : t('errors.current'),
    next: values.next.length >= 8 && values.next.length <= 128
      ? null
      : t('errors.next'),
    repeat: values.repeat === values.next
      ? null
      : t('errors.repeat'),
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setAttempted(true)
    setFailure(null)
    if (Object.values(errors).some(Boolean))
      return
    void run(
      () =>
        apiRequest('/api/v1/admin/settings/password', {
          method: 'POST',
          body: { currentPassword: values.current, newPassword: values.next },
          // A wrong current password must not sign the user out.
          allowUnauthorized: true,
        }),
      {
        success: t('done'),
        onSuccess: () => {
          setValues(empty)
          setAttempted(false)
        },
        onError: error => setFailure(errorMessage(error)),
      },
    )
  }

  return (
    <form onSubmit={submit} noValidate>
      <Card className="gap-0 overflow-hidden">
        <div className="flex flex-col gap-4 p-5">
          <input
            type="text"
            name="username"
            autoComplete="username"
            value={user.username}
            readOnly
            hidden
          />
          {fields.map(({ key, autoComplete }) => (
            <Field
              key={key}
              label={t(key)}
              htmlFor={`password-${key}`}
              error={attempted ? errors[key] : undefined}
            >
              <Input
                id={`password-${key}`}
                type="password"
                autoComplete={autoComplete}
                value={values[key]}
                aria-invalid={attempted && Boolean(errors[key])}
                onChange={event => setValues(v => ({ ...v, [key]: event.target.value }))}
                className="max-w-sm"
              />
            </Field>
          ))}
          {failure
            ? <Notice tone="bad">{failure}</Notice>
            : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-border bg-muted/40 px-5 py-3">
          <Button type="submit" disabled={!dirty || pending}>
            {t('submit')}
          </Button>
        </div>
      </Card>
    </form>
  )
}

export function AccessSettings({ activeApiTokens }: { activeApiTokens: number }) {
  const t = useTranslations('settings.access')
  const role = useTranslations('role')
  const { user } = useInstance()

  return (
    <div className="flex flex-col gap-6">
      <Section title={t('account')} icon={UserRound}>
        <PropertyList
          items={[
            {
              label: t('username'),
              value: <span className="font-data">{user.username}</span>,
            },
            {
              label: t('email'),
              value: <span className="font-data">{user.email}</span>,
            },
            {
              label: t('role'),
              value: role(user.role),
            },
          ]}
        />
      </Section>
      <Section title={t('password.title')} icon={KeyRound}>
        <PasswordForm />
      </Section>
      <Section title={t('tokens.title')} icon={Code2}>
        <Card className="flex-row flex-wrap items-center justify-between gap-3 p-4">
          <p className="text-muted-foreground">{t('tokens.count', { count: activeApiTokens })}</p>
          <Button variant="outline" asChild>
            <Link to="/hosts/tokens?type=api">{t('tokens.manage')}</Link>
          </Button>
        </Card>
      </Section>
    </div>
  )
}
