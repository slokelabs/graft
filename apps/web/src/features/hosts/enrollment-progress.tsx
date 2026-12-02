import type { HostDetail } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import {
  Check,
  CheckCircle2,
  Download,
  KeyRound,
  OctagonX,
  Radio,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'use-intl'
import { Notice } from '@/components/graft/layout'
import { useLiveEvent } from '@/components/providers/live'
import { Card } from '@/components/ui/card'
import { apiRequest } from '@/lib/api-client'
import { useErrorMessage } from '@/lib/hooks'
import { cn } from '@/lib/utils'

// Live events drive updates; polling covers a dropped stream.
const POLL_MS = 5_000

const steps = [
  { key: 'waiting', icon: Radio },
  { key: 'enrolled', icon: KeyRound },
  { key: 'pulled', icon: Download },
  { key: 'applied', icon: CheckCircle2 },
] as const

function summarize(host: HostDetail | null, tokenId: string) {
  const token = host?.tokens.find(item => item.id === tokenId)
  const enrolled = Boolean(
    host && (token
      ? token.spentAt !== null
      : host.lastSeenAt !== null),
  )
  const grants = host?.grants ?? []
  const total = grants.length
  const pulledCount = grants.filter(
    g => g.expectedFingerprint && g.pulledFingerprint === g.expectedFingerprint,
  ).length
  const appliedCount = grants.filter(
    g => g.expectedFingerprint && g.appliedFingerprint === g.expectedFingerprint,
  ).length
  const failed = enrolled
    ? grants.filter(g => g.lastHookExitCode !== null && g.lastHookExitCode !== 0)
    : []
  const unissued = grants.filter(g => !g.expectedFingerprint)
  const pulled = enrolled && total > 0 && pulledCount === total
  const applied = pulled && appliedCount === total && failed.length === 0
  // Number of completed steps: "waiting" is complete once the host enrolls.
  const completed = applied
    ? 4
    : pulled
      ? 3
      : enrolled ? 2 : 0
  return {
    enrolled,
    total,
    pulledCount,
    appliedCount,
    failed,
    unissued,
    applied,
    completed,
  }
}

type Props = {
  hostId: string
  tokenId: string
  onEnrolled?: () => void
}

export function EnrollmentProgress({ hostId, tokenId, onEnrolled }: Props) {
  const t = useTranslations('enroll.progress')
  const errorMessage = useErrorMessage()
  const [host, setHost] = useState<HostDetail | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const state = summarize(host, tokenId)
  const doneRef = useRef(false)
  doneRef.current = state.applied

  const load = useCallback(async () => {
    try {
      const response = await apiRequest<{ host: HostDetail }>(`/api/v1/admin/hosts/${hostId}`)
      setHost(response.host)
      setFailure(null)
    }
    catch (error) {
      setFailure(errorMessage(error))
    }
  }, [hostId, errorMessage])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => {
      if (!doneRef.current)
        void load()
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  useLiveEvent((event) => {
    if (event.type === 'host.updated' && (!event.entityId || event.entityId === hostId)) {
      void load()
    }
  })

  useEffect(() => {
    if (state.enrolled)
      onEnrolled?.()
  }, [state.enrolled, onEnrolled])

  const progress = state.completed <= 1
    ? 0
    : Math.min(100, (state.completed - 1) / (steps.length - 1) * 100)

  return (
    <Card className="gap-4 p-5">
      <ol
        aria-live="polite"
        className="relative flex flex-col gap-5 sm:flex-row sm:gap-0"
      >
        <span
          className="absolute top-4 bottom-4 left-4.5 w-px bg-border sm:top-4.5 sm:right-[12.5%] sm:bottom-auto sm:left-[12.5%] sm:h-px sm:w-auto"
          aria-hidden
        />
        <span
          className="absolute top-4.5 left-[12.5%] hidden h-px bg-ok transition-[width] duration-500 sm:block"
          style={{ width: `${progress * 0.75}%` }}
          aria-hidden
        />
        {steps.map(({ key, icon: Icon }, index) => {
          const failed = key === 'applied' && state.failed.length > 0
          const complete = index < state.completed
          const current = !complete && !failed && index === state.completed
          const skipped = state.total === 0 && index >= 2
          const counter
            = state.enrolled && state.total > 0 && key === 'pulled'
              ? `${state.pulledCount}/${state.total}`
              : state.enrolled && state.total > 0 && key === 'applied'
                ? `${state.appliedCount}/${state.total}`
                : null
          const Glyph: LucideIcon = failed
            ? OctagonX
            : complete ? Check : Icon
          return (
            <li
              key={key}
              aria-current={current ? 'step' : undefined}
              className={cn(
                'relative flex flex-1 items-center gap-3 sm:flex-col sm:items-center sm:gap-2 sm:text-center',
                !complete && !current && !failed && 'text-faint',
              )}
            >
              <span className="relative flex size-9 shrink-0 items-center justify-center">
                {current && !skipped
                  ? (
                      <span
                        className="absolute inset-0 animate-spin-slow rounded-full border border-dashed border-link/60"
                        aria-hidden
                      />
                    )
                  : null}
                <span
                  className={cn(
                    'flex size-8 items-center justify-center rounded-full border transition-colors',
                    complete && 'border-ok bg-ok text-card',
                    current && 'border-link bg-link/10 text-link',
                    failed && 'border-bad bg-bad/10 text-bad',
                    !complete && !current && !failed && 'border-border bg-muted text-faint',
                  )}
                  role="img"
                  aria-label={t(
                    failed
                      ? 'state.failed'
                      : complete
                        ? 'state.done'
                        : current ? 'state.current' : 'state.upcoming',
                  )}
                >
                  <Glyph className="size-4" aria-hidden />
                </span>
              </span>
              <span className="flex min-w-0 flex-col gap-0.5 sm:items-center">
                <span
                  className={cn(
                    'whitespace-nowrap',
                    (complete || current) && 'font-medium text-foreground',
                    failed && 'font-medium text-bad',
                  )}
                >
                  {t(key)}
                </span>
                {counter
                  ? <span className="font-data text-faint">{counter}</span>
                  : null}
              </span>
            </li>
          )
        })}
      </ol>
      {state.enrolled && state.total === 0
        ? <p className="text-muted-foreground">{t('noGrants')}</p>
        : null}
      {state.unissued.length > 0
        ? (
            <p className="text-muted-foreground">
              {t('unissued', {
                names: state.unissued.map(g => g.commonName).join(', '),
              })}
            </p>
          )
        : null}
      {state.failed.map(grant => (
        <div key={grant.id} className="flex flex-col gap-1.5 border-t border-border pt-3">
          <p className="text-bad">
            {t('hookFailed', { name: grant.commonName, code: grant.lastHookExitCode ?? 0 })}
          </p>
          {grant.lastHookOutput
            ? (
                <pre className="max-h-40 overflow-auto rounded-md border border-border bg-muted p-2 font-data whitespace-pre-wrap">
                  {grant.lastHookOutput}
                </pre>
              )
            : null}
        </div>
      ))}
      {failure
        ? <Notice tone="bad">{failure}</Notice>
        : null}
    </Card>
  )
}
