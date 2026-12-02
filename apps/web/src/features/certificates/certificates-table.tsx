import type { CertificateSummary } from '@graft/contract'
import type { SortingState } from '@tanstack/react-table'
import {
  badgeSeverity,
  ChallengeTypeSchema,
  primaryCertificateBadge,
} from '@graft/contract'
import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_text,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import { ArrowDown, ArrowUp, Plus, Server, ShieldCheck } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslations } from 'use-intl'
import { ExpiryBar } from '@/components/graft/expiry-bar'
import { FilterBar, FilterSelect, SearchInput } from '@/components/graft/filter-bar'
import { ChallengeBadge } from '@/components/graft/graphics'
import { EmptyState, PageHeader } from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { CertificateRowStatus, EnvironmentTag } from '@/components/graft/status-badge'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Badge, Kbd } from '@/components/ui/misc'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useListKeys } from '@/lib/hooks'
import { useUrlFilters } from '@/lib/url-state'
import { cn } from '@/lib/utils'

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    text: sortFn_text,
  },
})

const columnHelper = createColumnHelper<typeof features, CertificateSummary>()

const filterKeys = ['q', 'status', 'issuer', 'challenge'] as const
const statuses = [
  'expired',
  'revoked',
  'failed',
  'expiring',
  'pending',
  'valid',
  'none',
] as const

const compact = (value: string) => value.toLowerCase().replace(/:/g, '')

function matchesQuery(certificate: CertificateSummary, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle)
    return true
  const names = [certificate.name, certificate.commonName, ...certificate.subjectAltNames]
  if (names.some(name => name.toLowerCase().includes(needle)))
    return true
  const { serial, fingerprintSha256 } = certificate.activeVersion ?? {}
  const digest = compact(needle)
  return [serial, fingerprintSha256].some(value => value && compact(value).includes(digest))
}

/** Severity first, then the earliest expiry. */
function compareStatus(a: CertificateSummary, b: CertificateSummary): number {
  return (
    badgeSeverity(primaryCertificateBadge(a.validity, a.operation))
    - badgeSeverity(primaryCertificateBadge(b.validity, b.operation))
    || (a.activeVersion?.notAfter ?? Infinity) - (b.activeVersion?.notAfter ?? Infinity)
  )
}

export function CertificatesTable({ certificates }: { certificates: CertificateSummary[] }) {
  const t = useTranslations('certificates')
  const status = useTranslations('status')
  const challenge = useTranslations('challenge')
  const navigate = useNavigate()
  const canWrite = useCanWrite()
  const searchRef = useRef<HTMLInputElement>(null)
  const { values, set, reset } = useUrlFilters(filterKeys)
  const [sorting, setSorting] = useState<SortingState>([
    { id: 'status', desc: false },
  ])

  const filtered = useMemo(
    () =>
      certificates.filter(
        certificate =>
          matchesQuery(certificate, values.q)
          && (!values.status
            || certificate.validity === values.status
            || certificate.operation === values.status)
          && (!values.issuer || certificate.issuerId === values.issuer)
          && (!values.challenge || certificate.challengeType === values.challenge),
      ),
    [
      certificates,
      values.q,
      values.status,
      values.issuer,
      values.challenge,
    ],
  )

  const columns = useMemo(
    () => columnHelper.columns([
      columnHelper.accessor(row => row.validity, {
        id: 'status',
        header: t('columns.status'),
        sortFn: (a, b) => compareStatus(a.original, b.original),
        cell: ({ row: { original } }) => (
          <CertificateRowStatus validity={original.validity} operation={original.operation} />
        ),
      }),
      columnHelper.accessor(row => row.commonName, {
        id: 'name',
        header: t('columns.name'),
        cell: ({ row: { original } }) => {
          const others = original.subjectAltNames.filter(san => san !== original.commonName)
          return (
            <span className="flex items-center gap-2 whitespace-nowrap">
              <Link
                to={`/certificates/${original.id}`}
                onClick={event => event.stopPropagation()}
                className={cn(
                  'max-w-80 truncate font-data font-medium hover:underline',
                  original.validity === 'revoked' && 'text-muted-foreground line-through',
                )}
              >
                {original.commonName}
              </Link>
              {others.length > 0
                ? (
                    <Badge className="font-data" title={others.join('\n')}>
                      {t('moreNames', { count: others.length })}
                    </Badge>
                  )
                : null}
              {original.name !== original.commonName
                ? (
                    <span className="max-w-40 truncate text-xs text-faint">{original.name}</span>
                  )
                : null}
            </span>
          )
        },
      }),
      columnHelper.accessor(row => row.issuerName, {
        id: 'issuer',
        header: t('columns.issuer'),
        cell: ({ row: { original } }) => (
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            <span className="truncate">{original.issuerName}</span>
            <EnvironmentTag environment={original.issuerEnvironment} />
          </span>
        ),
      }),
      columnHelper.accessor(row => row.challengeType, {
        id: 'challenge',
        header: t('columns.challenge'),
        cell: ({ row: { original } }) => (
          <span className="inline-flex items-center whitespace-nowrap">
            <ChallengeBadge type={original.challengeType} />
          </span>
        ),
      }),
      columnHelper.accessor(row => row.activeVersion?.notAfter ?? Number.MAX_SAFE_INTEGER, {
        id: 'lifetime',
        header: t('columns.lifetime'),
        cell: ({ row: { original } }) => (
          <ExpiryBar
            notBefore={original.activeVersion?.notBefore}
            notAfter={original.activeVersion?.notAfter}
            renewsAt={original.renewsAt}
            validity={original.validity}
          />
        ),
      }),
      columnHelper.accessor(row => row.grantedHostCount, {
        id: 'hosts',
        header: t('columns.hosts'),
        cell: ({ row: { original } }) => {
          if (original.grantedHostCount === 0)
            return <span className="text-faint">—</span>
          const behind = original.syncedHostCount < original.grantedHostCount
          const noneSynced = original.syncedHostCount === 0
          return (
            <span
              title={t('hostsSynced', {
                synced: original.syncedHostCount,
                total: original.grantedHostCount,
              })}
              className={cn(
                'inline-flex items-center gap-1.5 whitespace-nowrap font-data tabular-nums',
                behind
                  ? (noneSynced ? 'font-medium text-bad' : 'font-medium text-warn')
                  : 'text-muted-foreground',
              )}
            >
              <Server className={cn('size-3.5 shrink-0', !behind && 'text-faint')} aria-hidden />
              {original.syncedHostCount}
              /
              {original.grantedHostCount}
            </span>
          )
        },
      }),
      columnHelper.accessor(row => row.activeVersion?.createdAt ?? 0, {
        id: 'renewed',
        header: t('columns.lastRenewed'),
        cell: ({ row: { original } }) => (
          <RelativeTime
            value={original.activeVersion?.createdAt}
            fallback={t('never')}
            className="text-muted-foreground"
          />
        ),
      }),
    ]),
    [t],
  )

  const table = useTable({
    features,
    data: filtered,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getRowId: row => row.id,
    enableSortingRemoval: false,
    sortDescFirst: false,
  })

  const rows = table.getRowModel().rows
  const open = useCallback(
    (index: number) => {
      const row = table.getRowModel().rows[index]
      if (row)
        navigate(`/certificates/${row.original.id}`)
    },
    [navigate, table],
  )
  const create = useCallback(() => navigate('/certificates/new'), [navigate])
  const selected = useListKeys({
    count: rows.length,
    searchRef,
    onOpen: open,
    onCreate: canWrite ? create : undefined,
  })

  const issuers = [
    ...new Map(certificates.map(c => [c.issuerId, c.issuerName])).entries(),
  ]
  const request = canWrite
    ? (
        <Button asChild>
          <Link to="/certificates/new">
            <Plus />
            {t('request')}
          </Link>
        </Button>
      )
    : null

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t('title')} icon={ShieldCheck} actions={request} />
      {certificates.length === 0
        ? (
            <EmptyState graphic="certificates" message={t('empty')} action={request} />
          )
        : (
            <>
              <FilterBar
                trailing={(
                  <span aria-live="polite" className="tabular-nums">
                    {t('showing', { shown: rows.length, total: certificates.length })}
                  </span>
                )}
              >
                <SearchInput
                  inputRef={searchRef}
                  value={values.q}
                  onChange={value => set('q', value)}
                  label={t('search')}
                />
                <FilterSelect
                  label={t('columns.status')}
                  allLabel={t('filters.allStatuses')}
                  value={values.status}
                  onChange={value => set('status', value)}
                  options={statuses.map(value => ({
                    value,
                    label: status(value),
                  }))}
                />
                <FilterSelect
                  label={t('columns.issuer')}
                  allLabel={t('filters.allIssuers')}
                  value={values.issuer}
                  onChange={value => set('issuer', value)}
                  options={issuers.map(([value, label]) => ({ value, label }))}
                />
                <FilterSelect
                  label={t('columns.challenge')}
                  allLabel={t('filters.allChallenges')}
                  value={values.challenge}
                  onChange={value => set('challenge', value)}
                  options={ChallengeTypeSchema.options.map(value => ({
                    value,
                    label: challenge(value),
                  }))}
                />
              </FilterBar>
              {rows.length === 0
                ? (
                    <EmptyState
                      graphic="certificates"
                      message={t('noMatch')}
                      action={(
                        <Button variant="outline" onClick={reset}>
                          {t('clearFilters')}
                        </Button>
                      )}
                    />
                  )
                : (
                    <Table>
                      <TableHeader>
                        {table.getHeaderGroups().map(group => (
                          <TableRow key={group.id}>
                            {group.headers.map((header) => {
                              const direction = header.column.getIsSorted()
                              return (
                                <TableHead
                                  key={header.id}
                                  aria-sort={
                                    direction === 'asc'
                                      ? 'ascending'
                                      : direction === 'desc'
                                        ? 'descending'
                                        : undefined
                                  }
                                >
                                  <button
                                    type="button"
                                    onClick={header.column.getToggleSortingHandler()}
                                    className="inline-flex items-center gap-1 rounded-sm hover:text-foreground"
                                  >
                                    <table.FlexRender header={header} />
                                    {direction === 'asc'
                                      ? <ArrowUp className="size-3" />
                                      : null}
                                    {direction === 'desc'
                                      ? <ArrowDown className="size-3" />
                                      : null}
                                  </button>
                                </TableHead>
                              )
                            })}
                          </TableRow>
                        ))}
                      </TableHeader>
                      <TableBody>
                        {rows.map((row, index) => (
                          <TableRow
                            key={row.id}
                            data-selected={index === selected}
                            onClick={() => open(index)}
                            className="cursor-pointer"
                          >
                            {row.getAllCells().map(cell => (
                              <TableCell key={cell.id}>
                                <table.FlexRender cell={cell} />
                              </TableCell>
                            ))}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-faint max-md:hidden">
                <span className="flex items-center gap-1">
                  <Kbd>/</Kbd>
                  {' '}
                  {t('keys.search')}
                </span>
                <span className="flex items-center gap-1">
                  <Kbd>j</Kbd>
                  <Kbd>k</Kbd>
                  {' '}
                  {t('keys.move')}
                </span>
                <span className="flex items-center gap-1">
                  <Kbd>↵</Kbd>
                  {' '}
                  {t('keys.open')}
                </span>
                {canWrite
                  ? (
                      <span className="flex items-center gap-1">
                        <Kbd>c</Kbd>
                        {' '}
                        {t('keys.create')}
                      </span>
                    )
                  : null}
              </p>
            </>
          )}
    </div>
  )
}
