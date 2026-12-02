import type { CertificateDetail } from '@graft/contract'
import { Calendar, Clock, RefreshCw, ShieldAlert } from 'lucide-react'
import { useTranslations } from 'use-intl'
import { ExpiryBar } from '@/components/graft/expiry-bar'
import { EmptyState } from '@/components/graft/layout'
import { useNow } from '@/components/providers/now'
import { Card } from '@/components/ui/card'
import { formatDate } from '@/lib/format'
import { useDuration } from '@/lib/hooks'
import { cn } from '@/lib/utils'

export function Lifetime({ certificate }: { certificate: CertificateDetail }) {
  const t = useTranslations('certificate.lifetime')
  const now = useNow()
  const duration = useDuration()
  const version = certificate.activeVersion
  const { renewsAt, validity, autoRenew } = certificate

  if (!version) {
    return (
      <EmptyState
        graphic="certificates"
        message={t(certificate.operation === 'pending'
          ? 'pending'
          : 'none')}
      />
    )
  }

  const remaining = version.notAfter - now
  const expired = validity === 'expired' || remaining <= 0
  const expiry
    = validity === 'revoked'
      ? t('revoked')
      : remaining <= 0
        ? t('expired', {
            value: duration(remaining),
          })
        : t('remaining', {
            value: duration(remaining),
          })
  const renewal
    = validity === 'revoked'
      ? null
      : !autoRenew
          ? t('autoRenewOff')
          : renewsAt == null
            ? null
            : renewsAt <= now
              ? t('renewalDue')
              : t('renews', {
                  date: formatDate(renewsAt),
                })

  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <Calendar className="size-3.5 shrink-0 text-faint" aria-hidden />
          <span className="text-faint">{t('issued')}</span>
          <span className="font-data text-foreground">{formatDate(version.notBefore)}</span>
        </span>
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <Calendar className="size-3.5 shrink-0 text-faint" aria-hidden />
          <span className="text-faint">{t('expires')}</span>
          <span className="font-data text-foreground">{formatDate(version.notAfter)}</span>
        </span>
      </div>
      <ExpiryBar
        size="full"
        notBefore={version.notBefore}
        notAfter={version.notAfter}
        renewsAt={autoRenew ? renewsAt : null}
        validity={validity}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        {renewal
          ? (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                <RefreshCw className="size-3.5 shrink-0 text-faint" aria-hidden />
                {renewal}
              </span>
            )
          : <span />}
        <span
          className={cn(
            'inline-flex items-center gap-1.5 font-medium whitespace-nowrap',
            validity === 'expiring'
              ? 'text-warn'
              : expired
                ? 'text-bad'
                : 'text-foreground',
          )}
        >
          {expired
            ? <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
            : <Clock className="size-3.5 shrink-0 text-faint" aria-hidden />}
          {expiry}
        </span>
      </div>
    </Card>
  )
}
