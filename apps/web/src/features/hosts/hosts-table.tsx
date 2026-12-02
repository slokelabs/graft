import type { HostSummary, HostSyncState } from '@graft/contract'
import { HostSyncStateSchema } from '@graft/contract'
import {
  createColumnHelper,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import { Plus, Server, ShieldCheck } from 'lucide-react'
import { useCallback, useMemo, useRef } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslations } from 'use-intl'
import { FilterBar, FilterSelect, SearchInput } from '@/components/graft/filter-bar'
import { PlatformBadge } from '@/components/graft/graphics'
import { EmptyState, PageHeader } from '@/components/graft/layout'
import { RelativeTime } from '@/components/graft/relative-time'
import { SectionTabs } from '@/components/graft/section-tabs'
import { SyncBadge } from '@/components/graft/status-badge'
import { useCanWrite } from '@/components/providers/instance'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/misc'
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

const features = tableFeatures({})
const columnHelper = createColumnHelper<typeof features, HostSummary>()

const filterKeys = ['q', 'sync'] as const

const SEVERITY: Record<HostSyncState, number> = {
  apply_failed: 0,
  silent: 1,
  behind: 2,
  never_seen: 3,
  in_sync: 4,
}

/** Small mono pill for the CLI version. */
function VersionPill({ version }: { version: string | null }) {
  if (!version)
    return <span className="text-faint">—</span>
  return (
    <Badge className="font-data">
      {version}
    </Badge>
  )
}

export function HostsTable({ hosts }: { hosts: HostSummary[] }) {
  const t = useTranslations('hosts')
  const sync = useTranslations('sync')
  const navigate = useNavigate()
  const canWrite = useCanWrite()
  const searchRef = useRef<HTMLInputElement>(null)
  const { values, set, reset } = useUrlFilters(filterKeys)

  const filtered = useMemo(() => {
    const query = values.q.trim().toLowerCase()
    return hosts
      .filter(
        host =>
          (!values.sync || host.syncState === values.sync)
          && (!query
            || [
              host.name,
              host.ip ?? '',
              host.id,
              ...host.labels,
            ].some(field =>
              field.toLowerCase().includes(query),
            )),
      )
      .sort(
        (a, b) => SEVERITY[a.syncState] - SEVERITY[b.syncState] || a.name.localeCompare(b.name),
      )
  }, [hosts, values.q, values.sync])

  const columns = useMemo(
    () => columnHelper.columns([
      columnHelper.display({
        id: 'sync',
        header: t('columns.sync'),
        cell: ({ row: { original } }) => <SyncBadge state={original.syncState} />,
      }),
      columnHelper.display({
        id: 'name',
        header: t('columns.name'),
        cell: ({ row: { original } }) => {
          const visible = original.labels.slice(0, 2)
          const hidden = original.labels.length - visible.length
          return (
            <span className="flex items-center gap-2.5 whitespace-nowrap">
              <Link
                to={`/hosts/${original.id}`}
                onClick={event => event.stopPropagation()}
                className="max-w-56 truncate font-data font-medium hover:underline"
              >
                {original.name}
              </Link>
              <PlatformBadge platform={original.platform} arch={original.arch} />
              {visible.map(label => (
                <Badge key={label} className="max-w-32 truncate">
                  {label}
                </Badge>
              ))}
              {hidden > 0
                ? (
                    <Badge className="text-faint">
                      +
                      {hidden}
                    </Badge>
                  )
                : null}
            </span>
          )
        },
      }),
      columnHelper.display({
        id: 'certificates',
        header: t('columns.certificates'),
        cell: ({ row: { original } }) => {
          const behind = original.inSyncCertCount < original.grantedCertCount
          return (
            <span
              className={cn(
                'inline-flex items-center gap-1.5 font-data whitespace-nowrap',
                behind ? 'text-warn' : 'text-muted-foreground',
              )}
              title={t('certificatesSynced', {
                synced: original.inSyncCertCount,
                total: original.grantedCertCount,
              })}
            >
              <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
              <span className="tabular-nums">
                {original.inSyncCertCount}
                /
                {original.grantedCertCount}
              </span>
            </span>
          )
        },
      }),
      columnHelper.display({
        id: 'version',
        header: t('columns.version'),
        cell: ({ row: { original } }) => <VersionPill version={original.agentVersion} />,
      }),
      columnHelper.display({
        id: 'seen',
        header: t('columns.lastSeen'),
        cell: ({ row: { original } }) => (
          <RelativeTime value={original.lastSeenAt} fallback={t('never')} />
        ),
      }),
      columnHelper.display({
        id: 'ip',
        header: t('columns.ip'),
        cell: ({ row: { original } }) => (
          <span className="font-data text-muted-foreground">{original.ip ?? '—'}</span>
        ),
      }),
    ]),
    [t],
  )

  const table = useTable({
    features,
    data: filtered,
    columns,
    getRowId: row => row.id,
  })

  const open = useCallback(
    (index: number) => {
      const host = filtered[index]
      if (host)
        navigate(`/hosts/${host.id}`)
    },
    [filtered, navigate],
  )
  const create = useCallback(() => navigate('/hosts/new'), [navigate])
  const selected = useListKeys({
    count: filtered.length,
    searchRef,
    onOpen: open,
    onCreate: canWrite ? create : undefined,
  })

  const add = canWrite
    ? (
        <Button asChild>
          <Link to="/hosts/new">
            <Plus />
            {t('add')}
          </Link>
        </Button>
      )
    : null

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t('title')} icon={Server} actions={add} />
      <SectionTabs group="hosts" />
      {hosts.length === 0
        ? (
            <EmptyState
              graphic="hosts"
              message={t('empty')}
              action={add}
            />
          )
        : (
            <>
              <FilterBar trailing={t('showing', { shown: filtered.length, total: hosts.length })}>
                <SearchInput
                  inputRef={searchRef}
                  value={values.q}
                  onChange={value => set('q', value)}
                  label={t('search')}
                />
                <FilterSelect
                  label={t('columns.sync')}
                  allLabel={t('allStates')}
                  value={values.sync}
                  onChange={value => set('sync', value)}
                  options={HostSyncStateSchema.options.map(value => ({
                    value,
                    label: sync(value),
                  }))}
                />
              </FilterBar>
              {filtered.length === 0
                ? (
                    <EmptyState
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
                            {group.headers.map(header => (
                              <TableHead key={header.id}>
                                <table.FlexRender header={header} />
                              </TableHead>
                            ))}
                          </TableRow>
                        ))}
                      </TableHeader>
                      <TableBody>
                        {table.getRowModel().rows.map((row, index) => (
                          <TableRow
                            key={row.id}
                            data-selected={index === selected}
                            onClick={() => open(index)}
                            className="cursor-pointer"
                          >
                            {row.getAllCells().map(cell => (
                              <TableCell key={cell.id} className="whitespace-nowrap">
                                <table.FlexRender cell={cell} />
                              </TableCell>
                            ))}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
            </>
          )}
    </div>
  )
}
