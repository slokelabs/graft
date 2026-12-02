import type { CertificateOperation, CertificateValidity, HostSyncState, IssuerEnvironment, PrimaryBadge } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Tone } from './tones'
import { primaryCertificateBadge } from '@graft/contract'
import {
  Ban,
  CircleCheck,
  CircleMinus,
  CircleX,
  Clock,
  LoaderCircle,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react'
import { useTranslations } from 'use-intl'
import { cn } from '@/lib/utils'
import { IssuerBadge } from './graphics'
import { toneSurface } from './tones'

export type { Tone } from './tones'

type StatusPillProps = {
  tone: Tone
  icon: LucideIcon
  label: ReactNode
  spin?: boolean
  className?: string
}

/** Tinted pill with an icon; the base of every state badge. */
export function StatusPill({ tone, icon: Icon, label, spin, className }: StatusPillProps) {
  return (
    <span
      data-tone={tone}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border pr-2.5 pl-2 text-xs font-medium',
        toneSurface[tone],
        className,
      )}
    >
      <Icon className={cn('size-3.5 shrink-0', spin && 'animate-spin')} aria-hidden />
      {label}
    </span>
  )
}

type PillStyle = Pick<StatusPillProps, 'tone' | 'icon' | 'spin'>

const certificateBadges: Record<PrimaryBadge, PillStyle> = {
  expired: { tone: 'badSolid', icon: ShieldAlert },
  revoked: { tone: 'neutral', icon: Ban },
  failed: { tone: 'bad', icon: CircleX },
  expiring: { tone: 'warn', icon: Clock },
  pending: { tone: 'pending', icon: LoaderCircle, spin: true },
  valid: { tone: 'ok', icon: CircleCheck },
  none: { tone: 'neutral', icon: CircleMinus },
}

/** One axis, or the highest-priority state across validity and operation. */
export function StatusBadge({ status, className }: { status: PrimaryBadge, className?: string }) {
  const t = useTranslations('status')
  return <StatusPill {...certificateBadges[status]} label={t(status)} className={className} />
}

/** Validity and operation shown side by side; an idle operation stays quiet. */
export function CertificateStatus({
  validity,
  operation,
}: {
  validity: CertificateValidity
  operation: CertificateOperation
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StatusBadge status={validity} />
      {operation === 'idle'
        ? null
        : <StatusBadge status={operation} />}
    </span>
  )
}

/** Compact table form: the primary badge, plus the other axis when it adds information. */
export function CertificateRowStatus({
  validity,
  operation,
}: {
  validity: CertificateValidity
  operation: CertificateOperation
}) {
  const t = useTranslations('status')
  const primary = primaryCertificateBadge(validity, operation)
  const other = primary === operation
    ? validity
    : operation
  const showOther = other !== 'idle' && other !== primary && other !== 'valid' && other !== 'none'
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <StatusBadge status={primary} />
      {showOther
        ? <span className="text-xs text-faint">{t(other)}</span>
        : null}
    </span>
  )
}

const syncBadges: Record<HostSyncState, PillStyle> = {
  in_sync: { tone: 'ok', icon: CircleCheck },
  behind: { tone: 'warn', icon: TriangleAlert },
  apply_failed: { tone: 'bad', icon: CircleX },
  silent: { tone: 'neutral', icon: Clock },
  never_seen: { tone: 'neutral', icon: CircleMinus },
}

export function SyncBadge({ state, className }: { state: HostSyncState, className?: string }) {
  const t = useTranslations('sync')
  return <StatusPill {...syncBadges[state]} label={t(state)} className={className} />
}

type ResultBadgeProps = {
  ok: boolean
  label: string
  /** Overrides the tone derived from `ok`, e.g. `warn` for a state that is not an error. */
  tone?: Tone
  icon?: LucideIcon
}

export function ResultBadge({ ok, label, tone, icon }: ResultBadgeProps) {
  const resolved = tone ?? (ok ? 'ok' : 'bad')
  const fallback = resolved === 'ok'
    ? CircleCheck
    : resolved === 'warn'
      ? TriangleAlert
      : resolved === 'neutral'
        ? CircleMinus
        : CircleX
  return <StatusPill tone={resolved} icon={icon ?? fallback} label={label} />
}

export function PendingBadge({ label }: { label: string }) {
  return <StatusPill tone="pending" icon={LoaderCircle} spin label={label} />
}

export function EnvironmentTag({ environment }: { environment: IssuerEnvironment }) {
  return <IssuerBadge environment={environment} />
}
