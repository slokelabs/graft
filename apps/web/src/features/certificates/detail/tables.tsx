import type {
  CertificateHostAssignment,
  CertificateVersionStatus,
  CertificateVersionSummary,
  HostSummary,
  HostSyncState,
} from '@graft/contract'
import type { LucideIcon } from 'lucide-react'
import type { Tone } from '@/components/graft/tones'
import {
  Ban,
  CircleCheck,
  CircleMinus,
  Server,
  ShieldAlert,
  Terminal,
} from 'lucide-react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { Fingerprint } from '@/components/graft/fingerprint'
import { IconBox, PlatformBadge } from '@/components/graft/graphics'
import { EmptyState } from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { ResultBadge, StatusPill, SyncBadge } from '@/components/graft/status-badge'
import { Badge } from '@/components/ui/misc'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatDate } from '@/lib/format'

const hostSyncTone: Record<HostSyncState, Tone> = {
  in_sync: 'ok',
  behind: 'warn',
  apply_failed: 'bad',
  silent: 'neutral',
  never_seen: 'neutral',
}

const versionStatusPill: Record<CertificateVersionStatus, { tone: Tone, icon: LucideIcon }> = {
  active: { tone: 'ok', icon: CircleCheck },
  superseded: { tone: 'neutral', icon: CircleMinus },
  revoked: { tone: 'neutral', icon: Ban },
  expired: { tone: 'bad', icon: ShieldAlert },
}

export function CertificateHosts({
  hosts,
  versions,
  allHosts,
}: {
  hosts: CertificateHostAssignment[]
  versions: CertificateVersionSummary[]
  allHosts?: HostSummary[]
}) {
  const t = useTranslations('certificate.hosts')

  if (hosts.length === 0)
    return <EmptyState graphic="hosts" message={t('empty')} />

  const summaryById = new Map(allHosts?.map(item => [item.id, item]))

  const held = (fingerprint: string | null) => {
    if (!fingerprint)
      return <span className="text-faint">{t('none')}</span>
    const version = versions.find(item => item.fingerprintSha256 === fingerprint)
    return version
      ? (
          <Badge className="bg-card font-data text-foreground" title={fingerprint}>
            {t('version', { number: version.versionNumber })}
          </Badge>
        )
      : (
          <Fingerprint value={fingerprint} />
        )
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('columns.host')}</TableHead>
          <TableHead>{t('columns.sync')}</TableHead>
          <TableHead>{t('columns.applied')}</TableHead>
          <TableHead>{t('columns.pulled')}</TableHead>
          <TableHead>{t('columns.lastPull')}</TableHead>
          <TableHead>{t('columns.hook')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {hosts.map((host) => {
          const summary = summaryById.get(host.hostId)
          return (
            <TableRow key={host.hostId}>
              <TableCell>
                <div className="flex items-center gap-2.5">
                  <IconBox icon={Server} tone={hostSyncTone[host.syncState]} size="sm" />
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <Link to={`/hosts/${host.hostId}`} className="font-data font-medium hover:underline">
                      {host.hostName}
                    </Link>
                    {summary?.platform
                      ? <PlatformBadge platform={summary.platform} arch={summary.arch} />
                      : null}
                  </span>
                </div>
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <SyncBadge state={host.syncState} />
              </TableCell>
              <TableCell className="whitespace-nowrap">{held(host.appliedFingerprint)}</TableCell>
              <TableCell className="whitespace-nowrap">{held(host.pulledFingerprint)}</TableCell>
              <TableCell className="whitespace-nowrap">
                <RelativeTime
                  value={host.lastPullAt}
                  fallback={t('never')}
                  className="text-muted-foreground"
                />
              </TableCell>
              <TableCell className="max-w-64">
                <div className="flex flex-col gap-1">
                  {host.lastHookExitCode === null
                    ? (
                        <span className="text-faint">—</span>
                      )
                    : (
                        <span className="inline-flex items-center" title={host.lastHookError ?? undefined}>
                          <ResultBadge
                            ok={host.lastHookExitCode === 0}
                            icon={Terminal}
                            label={t('exit', { code: host.lastHookExitCode })}
                          />
                        </span>
                      )}
                  {host.lastHookError
                    ? (
                        <span className="block truncate font-data text-xs text-bad" title={host.lastHookError}>
                          {host.lastHookError}
                        </span>
                      )
                    : null}
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

export function CertificateVersions({ versions }: { versions: CertificateVersionSummary[] }) {
  const t = useTranslations('certificate.versions')
  const status = useTranslations('versionStatus')

  if (versions.length === 0)
    return <EmptyState graphic="certificates" message={t('empty')} />

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('columns.version')}</TableHead>
          <TableHead>{t('columns.serial')}</TableHead>
          <TableHead>{t('columns.sha256')}</TableHead>
          <TableHead>{t('columns.issued')}</TableHead>
          <TableHead>{t('columns.expires')}</TableHead>
          <TableHead>{t('columns.status')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {[...versions]
          .sort((a, b) => b.versionNumber - a.versionNumber)
          .map((version) => {
            const pill = versionStatusPill[version.status]
            return (
              <TableRow key={version.id}>
                <TableCell className="whitespace-nowrap">
                  <Badge className="bg-card font-data text-foreground">
                    v
                    {version.versionNumber}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Fingerprint value={version.serial} head={5} tail={5} />
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Fingerprint value={version.fingerprintSha256} head={5} tail={5} />
                </TableCell>
                <TableCell className="font-data whitespace-nowrap text-muted-foreground">
                  {formatDate(version.createdAt)}
                </TableCell>
                <TableCell className="font-data whitespace-nowrap text-muted-foreground">
                  {formatDate(version.notAfter)}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="inline-flex items-center gap-2">
                    <StatusPill tone={pill.tone} icon={pill.icon} label={status(version.status)} />
                    {version.reason
                      ? (
                          <span className="text-xs text-muted-foreground">{version.reason}</span>
                        )
                      : null}
                  </span>
                </TableCell>
              </TableRow>
            )
          })}
      </TableBody>
    </Table>
  )
}
