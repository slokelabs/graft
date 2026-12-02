import type { AuditLog } from '@graft/contract'
import type { ReactNode } from 'react'
import { Braces, ChevronDown, ChevronRight, Cpu, Server, User } from 'lucide-react'
import { Fragment, useState } from 'react'
import { Link } from 'react-router'
import { useTranslations } from 'use-intl'
import { EventIcon } from '@/components/graft/graphics'
import { EmptyState } from '@/components/graft/layout'
import { ResultBadge } from '@/components/graft/status-badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'

const targetRoutes: Record<string, (id: string) => string> = {
  certificate: id => `/certificates/${id}`,
  host: id => `/hosts/${id}`,
}

const actorIcons = {
  user: User,
  host: Server,
  system: Cpu,
} as const satisfies Record<AuditLog['actorType'], unknown>

type AuditTableProps = {
  items: AuditLog[]
  /** Replaces the default text of the empty state. */
  emptyMessage?: ReactNode
  emptyAction?: ReactNode
}

/** Rows expand to the JSON payload; the server redacts secrets before sending it. */
export function AuditTable({ items, emptyMessage, emptyAction }: AuditTableProps) {
  const t = useTranslations('audit')
  const [open, setOpen] = useState(() => new Set<string>())

  const toggle = (id: string) =>
    setOpen((previous) => {
      const next = new Set(previous)
      if (!next.delete(id))
        next.add(id)
      return next
    })

  if (items.length === 0)
    return <EmptyState graphic="audit" message={emptyMessage ?? t('empty')} action={emptyAction} />

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-10">
            <span className="sr-only">{t('columns.details')}</span>
          </TableHead>
          <TableHead>{t('columns.time')}</TableHead>
          <TableHead>{t('columns.actor')}</TableHead>
          <TableHead>{t('columns.event')}</TableHead>
          <TableHead>{t('columns.target')}</TableHead>
          <TableHead>{t('columns.source')}</TableHead>
          <TableHead>{t('columns.result')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => {
          const expanded = open.has(item.id)
          const route = item.targetType ? targetRoutes[item.targetType] : undefined
          const target = item.targetLabel ?? item.targetId
          const ActorIcon = actorIcons[item.actorType]
          return (
            <Fragment key={item.id}>
              <TableRow
                onClick={() => toggle(item.id)}
                className={cn('cursor-pointer', expanded && 'border-b-0 bg-muted/50')}
              >
                <TableCell className="w-10 pr-0">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-expanded={expanded}
                    aria-label={t('columns.details')}
                    className="flex text-faint"
                    onClick={(event) => {
                      event.stopPropagation()
                      toggle(item.id)
                    }}
                  >
                    {expanded
                      ? <ChevronDown />
                      : <ChevronRight />}
                  </Button>
                </TableCell>
                <TableCell className="font-data whitespace-nowrap text-muted-foreground">
                  {formatDateTime(item.createdAt)}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="flex items-center gap-2">
                    <ActorIcon className="size-3.5 shrink-0 text-faint" aria-hidden />
                    {item.actorName}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="flex items-center gap-2.5">
                    <EventIcon event={item.event} result={item.result} />
                    <span className="font-data">{item.event}</span>
                  </span>
                </TableCell>
                <TableCell className="max-w-64 truncate font-data" title={target ?? undefined}>
                  {target && route && item.targetId
                    ? (
                        <Link
                          to={route(item.targetId)}
                          onClick={event => event.stopPropagation()}
                          className="text-link hover:underline"
                        >
                          {target}
                        </Link>
                      )
                    : (
                        target ?? <span className="text-faint">—</span>
                      )}
                </TableCell>
                <TableCell className="font-data whitespace-nowrap text-muted-foreground">
                  {item.sourceIp ?? <span className="text-faint">—</span>}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="flex items-center">
                    <ResultBadge ok={item.result === 'ok'} label={t(`result.${item.result}`)} />
                  </span>
                </TableCell>
              </TableRow>
              {expanded
                ? (
                    <tr className="border-b border-border bg-muted/50">
                      <td colSpan={7} className="px-4 pt-1 pb-4">
                        <div className="overflow-hidden rounded-md border border-border bg-muted">
                          <p className="flex items-center gap-1.5 border-b border-border px-3 py-1.5 label-micro text-faint">
                            <Braces className="size-3.5" aria-hidden />
                            {t('payload')}
                          </p>
                          <pre className="max-h-80 overflow-auto px-3 py-2.5 font-data break-all whitespace-pre-wrap text-muted-foreground">
                            {JSON.stringify(
                              {
                                id: item.id,
                                actorType: item.actorType,
                                actorId: item.actorId,
                                targetType: item.targetType,
                                targetId: item.targetId,
                                payload: item.payload,
                              },
                              null,
                              2,
                            )}
                          </pre>
                        </div>
                      </td>
                    </tr>
                  )
                : null}
            </Fragment>
          )
        })}
      </TableBody>
    </Table>
  )
}
