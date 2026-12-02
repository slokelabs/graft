import type { FormEvent } from 'react'
import { LogIn } from 'lucide-react'
import { useState } from 'react'
import { useTranslations } from 'use-intl'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { apiRequest, ApiRequestError } from '@/lib/api-client'
import { formatCountdown } from '@/lib/format'
import { useCountdown } from '@/lib/hooks'
import { InsecureWarning } from './insecure-warning'

type Failure = 'invalid' | 'unreachable' | 'rateLimited'

const DEFAULT_RETRY_SECONDS = 60

export function LoginForm({ publicUrl }: { publicUrl: string }) {
  const t = useTranslations('login')
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null)
  const wait = useCountdown(blockedUntil)

  const hostname = URL.canParse(publicUrl)
    ? new URL(publicUrl).host
    : publicUrl

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setPending(true)
    setFailure(null)
    try {
      await apiRequest('/api/v1/auth/login', {
        method: 'POST',
        body: { identifier, password },
        allowUnauthorized: true,
      })
      window.location.replace('/')
    }
    catch (error) {
      const status = error instanceof ApiRequestError
        ? error.status
        : 0
      if (status === 429) {
        const seconds = (error as ApiRequestError).retryAfter ?? DEFAULT_RETRY_SECONDS
        setBlockedUntil(Date.now() + seconds * 1000)
        setFailure('rateLimited')
      }
      else {
        // One message for every credential problem avoids revealing which part was wrong.
        setFailure(status === 0 || status >= 500
          ? 'unreachable'
          : 'invalid')
      }
      setPending(false)
    }
  }

  const blocked = wait > 0

  return (
    <>
      <InsecureWarning />
      <Card className="gap-5 p-6 shadow-sm">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold">{t('title')}</h1>
          <p className="font-data break-all text-muted-foreground">{hostname}</p>
        </header>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label={t('identifier')} htmlFor="identifier">
            <Input
              id="identifier"
              name="username"
              autoComplete="username"
              autoFocus
              required
              value={identifier}
              onChange={event => setIdentifier(event.target.value)}
            />
          </Field>
          <Field label={t('password')} htmlFor="password">
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={event => setPassword(event.target.value)}
            />
          </Field>
          {failure === 'rateLimited'
            ? (
                blocked
                  ? (
                      <p role="alert" className="text-data text-bad">
                        {t('rateLimited', {
                          time: formatCountdown(wait * 1000),
                        })}
                      </p>
                    )
                  : null
              )
            : failure
              ? (
                  <p role="alert" className="text-data text-bad">
                    {t(failure)}
                  </p>
                )
              : null}
          <Button type="submit" className="w-full" disabled={pending || blocked}>
            <LogIn aria-hidden />
            {t('submit')}
          </Button>
        </form>
      </Card>
    </>
  )
}
