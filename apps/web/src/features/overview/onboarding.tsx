import type { OverviewResponse } from '@graft/contract'
import { ArrowRight, Check, CircleCheck, CircleDashed, Globe, KeyRound, Server, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { IconBox } from '@/components/graft/graphics'
import { StatusPill } from '@/components/graft/status-badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'

const steps = [
  {
    key: 'issuer',
    flag: 'hasIssuer',
    href: '/providers/issuers',
    icon: KeyRound,
  },
  {
    key: 'dns',
    flag: 'hasDnsProvider',
    href: '/providers/dns',
    icon: Globe,
  },
  {
    key: 'certificate',
    flag: 'hasCertificate',
    href: '/certificates/new',
    icon: ShieldCheck,
  },
  {
    key: 'host',
    flag: 'hasHost',
    href: '/hosts/new',
    icon: Server,
  },
] as const

/** Four setup steps; the first open one gets the primary action. */
export function Onboarding({ state }: { state: OverviewResponse['onboarding'] }) {
  const t = useTranslations('overview.onboarding')
  const next = steps.find(step => !state[step.flag])

  return (
    <ol className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {steps.map((step, index) => {
        const done = state[step.flag]
        const current = step === next
        return (
          <li key={step.key} className="flex min-w-0">
            <Card className={cn('flex-1 gap-3 p-4', current && 'border-border-strong shadow-sm')}>
              <div className="flex items-start justify-between gap-3">
                <span className="relative">
                  <IconBox
                    icon={step.icon}
                    size="lg"
                    tone={done
                      ? 'ok'
                      : current
                        ? 'pending'
                        : 'neutral'}
                  />
                  <span
                    className={cn(
                      'absolute -right-1.5 -bottom-1.5 inline-flex size-4.5 items-center justify-center rounded-full border font-mono text-[0.6875rem] leading-none font-semibold',
                      done
                        ? 'border-ok bg-ok text-card'
                        : 'border-border-strong bg-card text-foreground',
                    )}
                    aria-hidden
                  >
                    {done
                      ? <Check className="size-3" />
                      : index + 1}
                  </span>
                </span>
                <StatusPill
                  tone={done
                    ? 'ok'
                    : current
                      ? 'pending'
                      : 'neutral'}
                  icon={done
                    ? CircleCheck
                    : CircleDashed}
                  label={t(done
                    ? 'done'
                    : 'todo')}
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <p className={cn('font-semibold', done && 'text-muted-foreground')}>
                  {t(`${step.key}.title`)}
                </p>
                <p className="text-data text-muted-foreground">{t(`${step.key}.hint`)}</p>
              </div>
              {done
                ? null
                : (
                    <Button
                      variant={current
                        ? 'default'
                        : 'outline'}
                      size="sm"
                      className="mt-auto self-start"
                      asChild
                    >
                      <Link to={step.href}>
                        {t(`${step.key}.action`)}
                        <ArrowRight aria-hidden />
                      </Link>
                    </Button>
                  )}
            </Card>
          </li>
        )
      })}
    </ol>
  )
}
