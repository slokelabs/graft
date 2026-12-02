import type { OverviewResponse } from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { Tone } from '@/components/graft/tones'
import {
  CalendarClock,
  CircleCheck,
  CircleX,
  Clock,
  Server,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import { useTranslations } from 'use-intl'
import { MetricCard } from '@/components/graft/graphics'
import { RelativeTime } from '@/components/graft/relative-time'
import { StatusPill } from '@/components/graft/status-badge'
import { formatUtc } from '@/lib/format'

type Counts = OverviewResponse['counts']

type Pill = {
  label: string
  value: number
  tone: Tone
  icon: LucideIcon
  /** Problem counts disappear at zero. */
  problem?: boolean
}

function Pills({ items }: { items: Pill[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {items
        .filter(item => !item.problem || item.value > 0)
        .map(item => (
          <StatusPill
            key={item.label}
            tone={item.value > 0
              ? item.tone
              : 'neutral'}
            icon={item.icon}
            label={(
              <>
                {item.label}
                <span className="font-semibold tabular-nums">{item.value}</span>
              </>
            )}
          />
        ))}
    </span>
  )
}

/** Four stat cards: certificates, hosts, open problems and the next renewal. */
export function SummaryStrip({
  counts,
  nextRenewalAt,
}: {
  counts: Counts
  nextRenewalAt: number | null
}) {
  const t = useTranslations('overview.summary')
  const attention = useTranslations('overview.attention')

  const certificatesBroken = counts.certificatesExpired > 0 || counts.certificatesFailing > 0
  const attentionTotal = counts.certificatesAttention + counts.hostsAttention

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <MetricCard
        href="/certificates"
        label={t('certificates')}
        value={counts.certificatesTotal}
        icon={ShieldCheck}
        tone={certificatesBroken
          ? 'bad'
          : counts.certificatesExpiring > 0
            ? 'warn'
            : counts.certificatesValid > 0
              ? 'ok'
              : 'neutral'}
        progress={{
          value: counts.certificatesValid,
          max: counts.certificatesTotal,
          label: t('valid'),
        }}
        footer={(
          <Pills
            items={[
              {
                label: t('valid'),
                value: counts.certificatesValid,
                tone: 'ok',
                icon: CircleCheck,
              },
              {
                label: t('expiring'),
                value: counts.certificatesExpiring,
                tone: 'warn',
                icon: Clock,
                problem: true,
              },
              {
                label: t('expired'),
                value: counts.certificatesExpired,
                tone: 'bad',
                icon: ShieldAlert,
                problem: true,
              },
              {
                label: t('failing'),
                value: counts.certificatesFailing,
                tone: 'bad',
                icon: CircleX,
                problem: true,
              },
            ]}
          />
        )}
      />
      <MetricCard
        href="/hosts"
        label={t('hosts')}
        value={counts.hostsTotal}
        icon={Server}
        tone={counts.hostsAttention > 0
          ? 'warn'
          : counts.hostsInSync > 0
            ? 'ok'
            : 'neutral'}
        progress={{
          value: counts.hostsInSync,
          max: counts.hostsTotal,
          label: t('inSync'),
        }}
        footer={(
          <Pills
            items={[
              {
                label: t('inSync'),
                value: counts.hostsInSync,
                tone: 'ok',
                icon: CircleCheck,
              },
              {
                label: t('attention'),
                value: counts.hostsAttention,
                tone: 'warn',
                icon: TriangleAlert,
                problem: true,
              },
            ]}
          />
        )}
      />
      <MetricCard
        href="#attention"
        label={attention('title')}
        value={attentionTotal}
        icon={attentionTotal > 0
          ? TriangleAlert
          : CircleCheck}
        tone={attentionTotal === 0
          ? 'ok'
          : certificatesBroken
            ? 'bad'
            : 'warn'}
        footer={attentionTotal > 0
          ? (
              <Pills
                items={[
                  {
                    label: t('certificates'),
                    value: counts.certificatesAttention,
                    tone: certificatesBroken
                      ? 'bad'
                      : 'warn',
                    icon: ShieldCheck,
                    problem: true,
                  },
                  {
                    label: t('hosts'),
                    value: counts.hostsAttention,
                    tone: 'warn',
                    icon: Server,
                    problem: true,
                  },
                ]}
              />
            )
          : <StatusPill tone="ok" icon={CircleCheck} label={attention('none')} />}
      />
      <MetricCard
        label={attention('nextRenewal')}
        value={<RelativeTime value={nextRenewalAt} />}
        icon={CalendarClock}
        tone={nextRenewalAt === null
          ? 'neutral'
          : 'pending'}
        footer={(
          <span className="flex min-h-6 items-center font-data">
            {nextRenewalAt === null
              ? '—'
              : formatUtc(nextRenewalAt)}
          </span>
        )}
      />
    </div>
  )
}
