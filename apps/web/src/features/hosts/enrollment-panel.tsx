import type { IssuedTokenResponse } from '@graft/contract'
import { useCallback, useState } from 'react'
import { useTranslations } from 'use-intl'
import { Notice } from '@/components/graft/layout'
import { SecretReveal } from '@/components/graft/secret-reveal'
import { useNow } from '@/components/providers/now'
import { Button } from '@/components/ui/button'
import { apiRequest } from '@/lib/api-client'
import { formatCountdown } from '@/lib/format'
import { useAction, useCountdown } from '@/lib/hooks'
import { useLeaveGuard } from '@/lib/leave-guard'
import { EnrollCommands } from './enroll-commands'
import { EnrollmentProgress } from './enrollment-progress'

type Props = {
  hostId: string
  issued: IssuedTokenResponse
  installChecksum: string | null
  /** Called with a replacement after the previous token expired. */
  onReissued: (issued: IssuedTokenResponse) => void
  onCopiedChange?: (copied: boolean) => void
}

/** Single-use token, the commands that carry it, and live enrollment progress. */
export function EnrollmentPanel({
  hostId,
  issued,
  installChecksum,
  onReissued,
  onCopiedChange,
}: Props) {
  const t = useTranslations('enroll')
  const now = useNow()
  const { pending, run } = useAction()
  const [copied, setCopied] = useState(false)
  const [enrolled, setEnrolled] = useState(false)
  const expiresAt = issued.record.expiresAt
  // Anchor the deadline to the server clock so a skewed browser clock does not matter.
  const [deadline, setDeadline] = useState(() =>
    expiresAt === null
      ? null
      : Date.now() + (expiresAt - Math.max(now, issued.record.createdAt)),
  )
  const remaining = useCountdown(deadline)
  const expired = !enrolled && deadline !== null && remaining === 0

  useLeaveGuard(copied || enrolled || expired
    ? null
    : t('leaveWarning'))

  const markCopied = () => {
    setCopied(true)
    onCopiedChange?.(true)
  }
  const markEnrolled = useCallback(() => setEnrolled(true), [])

  const reissue = () =>
    run(
      () =>
        apiRequest<IssuedTokenResponse>('/api/v1/admin/tokens', {
          method: 'POST',
          body: { type: 'enrollment', hostId },
        }),
      {
        refresh: false,
        onSuccess: (next) => {
          const life = next.record.expiresAt
          setDeadline(life === null
            ? null
            : Date.now() + (life - next.record.createdAt))
          setCopied(false)
          onCopiedChange?.(false)
          onReissued(next)
        },
      },
    )

  return (
    <div className="flex flex-col gap-4">
      {expired
        ? (
            <Notice tone="warn" className="flex flex-wrap items-center justify-between gap-2">
              <span>{t('expired')}</span>
              <Button variant="outline" size="sm" disabled={pending} onClick={reissue}>
                {t('reissue')}
              </Button>
            </Notice>
          )
        : enrolled
          ? (
              <Notice>{t('spent')}</Notice>
            )
          : (
              <>
                <SecretReveal
                  value={issued.plaintext}
                  onCopied={markCopied}
                  notice={
                    deadline === null
                      ? t('noticeNoExpiry')
                      : t('notice', {
                          remaining: formatCountdown(remaining * 1000),
                        })
                  }
                />
                <EnrollCommands
                  key={issued.record.id}
                  token={issued.plaintext}
                  installChecksum={installChecksum}
                  onCopied={markCopied}
                />
              </>
            )}
      <EnrollmentProgress
        key={`progress-${issued.record.id}`}
        hostId={hostId}
        tokenId={issued.record.id}
        onEnrolled={markEnrolled}
      />
    </div>
  )
}
