import type { ChainLink } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { Tone } from './tones'
import {
  Award,
  Building2,
  Calendar,
  CircleCheck,
  Clock,
  Download,
  FileKey2,
  Fingerprint as FingerprintIcon,
  Hash,
  KeyRound,
  Shield,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react'
import { useTranslations } from 'use-intl'
import { useNow } from '@/components/providers/now'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/misc'
import { downloadText } from '@/lib/clipboard'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { CopyButton } from './copy-button'
import { Fingerprint } from './fingerprint'
import { IconBox } from './graphics'
import { StatusPill } from './status-badge'

const ORDER: Record<ChainLink['role'], number> = { leaf: 0, intermediate: 1, root: 2 }

const ROLE_VISUALS: Record<ChainLink['role'], { icon: LucideIcon, tone: Tone }> = {
  leaf: { icon: FileKey2, tone: 'ok' },
  intermediate: { icon: Award, tone: 'pending' },
  root: { icon: Shield, tone: 'neutral' },
}

type Problem = 'issuerMismatch' | 'expired' | 'notYetValid'

function problemsFor(link: ChainLink, parent: ChainLink | undefined, now: number): Problem[] {
  const problems: Problem[] = []
  if (parent && link.issuer !== parent.subject)
    problems.push('issuerMismatch')
  if (link.notAfter <= now)
    problems.push('expired')
  if (link.notBefore > now + 5 * 60_000)
    problems.push('notYetValid')
  return problems
}

function ChainConnector({ broken }: { broken: boolean }) {
  return (
    <div className="flex flex-1 flex-col items-center" aria-hidden>
      <svg
        viewBox="0 0 16 24"
        preserveAspectRatio="none"
        className="w-4 flex-1"
      >
        <line
          x1="8"
          y1="0"
          x2="8"
          y2="24"
          strokeWidth="1.5"
          strokeDasharray={broken ? '3 3' : undefined}
          vectorEffect="non-scaling-stroke"
          className={broken ? 'stroke-bad' : 'stroke-border-strong'}
        />
      </svg>
      <svg
        viewBox="0 0 16 16"
        fill="none"
        className="size-4 shrink-0"
      >
        <circle
          cx="8"
          cy="8"
          r="6"
          className={broken ? 'fill-card stroke-bad' : 'fill-card stroke-border-strong'}
          strokeWidth="1.25"
        />
        <path
          d="M5.5 7 8 9.75 10.5 7"
          className={broken ? 'stroke-bad' : 'stroke-muted-foreground'}
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <svg
        viewBox="0 0 16 12"
        preserveAspectRatio="none"
        className="h-3 w-4 shrink-0"
      >
        <line
          x1="8"
          y1="0"
          x2="8"
          y2="12"
          strokeWidth="1.5"
          strokeDasharray={broken ? '3 3' : undefined}
          vectorEffect="non-scaling-stroke"
          className={broken ? 'stroke-bad' : 'stroke-border-strong'}
        />
      </svg>
    </div>
  )
}

export function ChainInspector({ chain }: { chain: ChainLink[] }) {
  const t = useTranslations('chain')
  const status = useTranslations('status')
  const now = useNow()
  const links = [...chain].sort((a, b) => ORDER[a.role] - ORDER[b.role])
  const earliest = Math.min(...links.map(link => link.notAfter))

  return (
    <ol className="flex flex-col">
      {links.map((link, index) => {
        const problems = problemsFor(link, links[index + 1], now)
        const hasProblems = problems.length > 0
        const isExpired = problems.includes('expired')
        const hasIssuerMismatch = problems.includes('issuerMismatch')
        const isLast = index === links.length - 1
        const visual = ROLE_VISUALS[link.role]
        // Only public certificates are ever offered for copy or download.
        const pem = link.certPem.includes('PRIVATE KEY')
          ? null
          : link.certPem
        return (
          <li
            key={link.fingerprintSha256}
            className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-3"
          >
            <div className="flex flex-col items-center">
              {index > 0
                ? (
                    <svg
                      viewBox="0 0 16 12"
                      preserveAspectRatio="none"
                      className="h-3 w-4 shrink-0"
                      aria-hidden
                    >
                      <line
                        x1="8"
                        y1="0"
                        x2="8"
                        y2="12"
                        strokeWidth="1.5"
                        vectorEffect="non-scaling-stroke"
                        className="stroke-border-strong"
                      />
                    </svg>
                  )
                : <span className="h-3 shrink-0" aria-hidden />}
              <IconBox
                icon={visual.icon}
                tone={hasProblems ? 'bad' : visual.tone}
                size="md"
                className="relative z-10 shadow-xs"
              />
              {!isLast
                ? <ChainConnector broken={hasIssuerMismatch} />
                : null}
            </div>
            <div className={cn('min-w-0', !isLast && 'pb-4')}>
              <article
                className={cn(
                  'overflow-hidden rounded-lg border bg-card shadow-xs',
                  hasProblems ? 'border-bad/50' : 'border-border',
                )}
              >
                <header className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-2.5">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <Badge className="bg-card text-foreground">{t(`role.${link.role}`)}</Badge>
                    <h3 className="min-w-0 font-data text-sm font-medium break-all">
                      {link.subject}
                    </h3>
                    {hasProblems
                      ? (
                          <StatusPill
                            tone="bad"
                            icon={isExpired ? ShieldAlert : TriangleAlert}
                            label={isExpired
                              ? status('expired')
                              : status('failed')}
                          />
                        )
                      : (
                          <StatusPill
                            tone="ok"
                            icon={CircleCheck}
                            label={status('valid')}
                          />
                        )}
                    {link.notAfter === earliest && links.length > 1
                      ? (
                          <Badge className="border-warn/30 bg-warn/10 text-warn">
                            <Clock aria-hidden />
                            {t('earliest')}
                          </Badge>
                        )
                      : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Badge className="h-6 bg-card px-2 font-data text-foreground">
                      <KeyRound className="text-faint" aria-hidden />
                      {link.keyAlgorithm}
                    </Badge>
                    {pem
                      ? (
                          <>
                            <CopyButton value={pem} label={t('copyPem')} variant="outline" />
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                downloadText(`${link.role}.pem`, pem, 'application/x-pem-file')}
                            >
                              <Download />
                              {t('download')}
                            </Button>
                          </>
                        )
                      : null}
                  </div>
                </header>
                <dl className="grid gap-x-6 gap-y-2.5 px-4 py-3 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-0.5 sm:col-span-2">
                    <dt className="flex items-center gap-1.5 text-xs text-faint">
                      <Building2 className="size-3.5 shrink-0" aria-hidden />
                      {t('issuer')}
                    </dt>
                    <dd className="min-w-0 font-data break-all">{link.issuer}</dd>
                  </div>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <dt className="flex items-center gap-1.5 text-xs text-faint">
                      <Calendar className="size-3.5 shrink-0" aria-hidden />
                      {t('validity')}
                    </dt>
                    <dd className="font-data whitespace-nowrap">
                      {t('range', {
                        from: formatDate(link.notBefore),
                        to: formatDate(link.notAfter),
                      })}
                    </dd>
                  </div>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <dt className="flex items-center gap-1.5 text-xs text-faint">
                      <Hash className="size-3.5 shrink-0" aria-hidden />
                      {t('serial')}
                    </dt>
                    <dd className="min-w-0">
                      <Fingerprint value={link.serial} />
                    </dd>
                  </div>
                  <div className="flex min-w-0 flex-col gap-0.5 sm:col-span-2">
                    <dt className="flex items-center gap-1.5 text-xs text-faint">
                      <FingerprintIcon className="size-3.5 shrink-0" aria-hidden />
                      {t('sha256')}
                    </dt>
                    <dd className="min-w-0">
                      <Fingerprint value={link.fingerprintSha256} head={12} tail={8} />
                    </dd>
                  </div>
                </dl>
                {hasProblems
                  ? (
                      <ul className="flex flex-col gap-1 border-t border-bad/25 bg-bad/5 px-4 py-2.5 text-bad">
                        {problems.map(problem => (
                          <li key={problem} className="flex items-center gap-1.5">
                            <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
                            {t(`problems.${problem}`)}
                          </li>
                        ))}
                      </ul>
                    )
                  : null}
              </article>
            </div>
          </li>
        )
      })}
    </ol>
  )
}
