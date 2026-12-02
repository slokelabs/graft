import type { FormEvent } from 'react'
import { SetupRequestSchema } from '@graft/contract'
import { useState } from 'react'
import { useTranslations } from 'use-intl'
import { Notice } from '@/components/graft/layout'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { apiRequest } from '@/lib/api-client'
import { useErrorMessage } from '@/lib/hooks'
import { InsecureWarning } from './insecure-warning'

type FieldName = 'username' | 'email' | 'password' | 'publicUrl'

const fields: Array<{ name: FieldName, type: string, autoComplete: string, mono?: boolean }> = [
  { name: 'username', type: 'text', autoComplete: 'username' },
  { name: 'email', type: 'email', autoComplete: 'email' },
  { name: 'password', type: 'password', autoComplete: 'new-password' },
  {
    name: 'publicUrl',
    type: 'url',
    autoComplete: 'url',
    mono: true,
  },
]

export function SetupForm({ defaultPublicUrl }: { defaultPublicUrl: string }) {
  const t = useTranslations('setup')
  const errorMessage = useErrorMessage()
  const [values, setValues] = useState<Record<FieldName, string>>(() => ({
    username: 'admin',
    email: '',
    password: '',
    publicUrl: defaultPublicUrl,
  }))
  const [createLocalCa, setCreateLocalCa] = useState(true)
  const [invalid, setInvalid] = useState<Set<FieldName>>(() => new Set())
  const [failure, setFailure] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setFailure(null)
    const parsed = SetupRequestSchema.safeParse({ ...values, createLocalCa })
    if (!parsed.success) {
      const names = new Set(parsed.error.issues.map(issue => issue.path[0] as FieldName))
      setInvalid(names)
      document.getElementById([...names][0] ?? '')?.focus()
      return
    }
    setInvalid(new Set())
    setPending(true)
    try {
      await apiRequest('/api/v1/auth/setup', {
        method: 'POST',
        body: parsed.data,
        allowUnauthorized: true,
      })
      window.location.replace('/')
    }
    catch (error) {
      setFailure(errorMessage(error))
      setPending(false)
    }
  }

  return (
    <>
      <InsecureWarning />
      <Card className="gap-5 p-6 shadow-sm">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground">{t('intro')}</p>
        </header>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {fields.map(field => (
            <Field
              key={field.name}
              label={t(`fields.${field.name}`)}
              htmlFor={field.name}
              error={invalid.has(field.name)
                ? t(`errors.${field.name}`)
                : undefined}
              hint={field.name === 'publicUrl'
                ? t('publicUrlHint')
                : undefined}
            >
              <Input
                id={field.name}
                name={field.name}
                type={field.type}
                autoComplete={field.autoComplete}
                spellCheck={false}
                autoFocus={field.name === 'username'}
                aria-invalid={invalid.has(field.name)}
                className={field.mono ? 'font-data' : undefined}
                value={values[field.name]}
                onChange={event =>
                  setValues(previous => ({ ...previous, [field.name]: event.target.value }))}
              />
            </Field>
          ))}
          <label className="flex items-start gap-3 rounded-md border border-border bg-muted/40 p-3">
            <Switch checked={createLocalCa} onCheckedChange={setCreateLocalCa} />
            <span>
              <span className="font-medium">{t('localCa')}</span>
              <span className="block text-data text-muted-foreground">{t('localCaHint')}</span>
            </span>
          </label>
          {failure
            ? <Notice tone="bad">{failure}</Notice>
            : null}
          <Button type="submit" className="w-full" disabled={pending}>
            {t('submit')}
          </Button>
        </form>
      </Card>
    </>
  )
}
