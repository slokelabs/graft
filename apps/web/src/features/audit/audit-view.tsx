import type { AuditLog } from '@graft/contract'
import type { FormEvent } from 'react'
import type { AuditFilters, AuditRange } from './filters'
import { ArrowUp, ChevronDown, Download, ListFilter, LoaderCircle, Radio, ScrollText, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useTranslations } from 'use-intl'
import { FilterBar, FilterSelect, SearchInput } from '@/components/graft/filter-bar'
import { Notice, PageHeader } from '@/components/graft/layout'
import { useLive, useLiveEvent } from '@/components/providers/live'
import { useNow } from '@/components/providers/now'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { apiRequest } from '@/lib/api-client'
import { downloadText } from '@/lib/clipboard'
import { useErrorMessage } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { AuditTable } from './audit-table'
import { AUDIT_PAGE_SIZE, auditQuery, auditRanges } from './filters'

type Page = { items: AuditLog[], nextCursor: string | null }

/** Scrolling further than this pauses the stream so rows do not move while reading. */
const PAUSE_SCROLL_PX = 120
const FALLBACK_POLL_MS = 10_000

const textFilters = [
  { key: 'actor', width: 'sm:w-44' },
  { key: 'event', width: 'sm:w-44' },
  { key: 'target', width: 'sm:w-56' },
] as const

function merge(incoming: AuditLog[], current: AuditLog[]): AuditLog[] {
  const known = new Set(current.map(item => item.id))
  const fresh = incoming.filter(item => !known.has(item.id))
  return fresh.length > 0
    ? [
        ...fresh,
        ...current,
      ]
    : current
}

export function AuditView({ filters, initial }: { filters: AuditFilters, initial: Page }) {
  const t = useTranslations('audit')
  const navigate = useNavigate()
  const now = useNow()
  const { status } = useLive()
  const errorMessage = useErrorMessage()
  const [items, setItems] = useState(initial.items)
  const [cursor, setCursor] = useState(initial.nextCursor)
  const [draft, setDraft] = useState(filters)
  const [follow, setFollow] = useState(false)
  const [paused, setPaused] = useState(false)
  const [buffered, setBuffered] = useState<AuditLog[]>([])
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const pausedRef = useRef(paused)
  const bufferedRef = useRef(buffered)

  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  useEffect(() => {
    bufferedRef.current = buffered
  }, [buffered])

  const flushBuffered = useCallback(() => {
    if (bufferedRef.current.length === 0)
      return
    const pending = bufferedRef.current
    bufferedRef.current = []
    setItems(previous => merge(pending, previous))
    setBuffered([])
  }, [])

  const handleFollowChange = (next: boolean) => {
    setFollow(next)
    if (!next) {
      pausedRef.current = false
      setPaused(false)
      flushBuffered()
      return
    }
    const isPaused = window.scrollY > PAUSE_SCROLL_PX
    pausedRef.current = isPaused
    setPaused(isPaused)
  }

  const since = filters.range
    ? now - auditRanges[filters.range]
    : 0
  const visible = items.filter(item => item.createdAt >= since)
  const reachedRangeStart = visible.length < items.length

  const apply = (next: AuditFilters) => {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(next)) {
      if (value.trim())
        query.set(key, value.trim())
    }
    const text = query.toString()
    navigate(text
      ? `/audit?${text}`
      : '/audit')
  }

  const fetchLatest = useCallback(async () => {
    try {
      const page = await apiRequest<Page>(
        `/api/v1/admin/audit${auditQuery(filters, {
          limit: String(AUDIT_PAGE_SIZE),
        })}`,
      )
      if (pausedRef.current)
        setBuffered(previous => merge(page.items, previous))
      else setItems(previous => merge(page.items, previous))
      setFailure(null)
    }
    catch (error) {
      setFailure(errorMessage(error))
    }
  }, [filters, errorMessage])

  useLiveEvent((event) => {
    if (follow && event.type === 'audit.created')
      void fetchLatest()
  })

  useEffect(() => {
    if (!follow)
      return
    void fetchLatest()
    if (status === 'live')
      return
    const timer = window.setInterval(fetchLatest, FALLBACK_POLL_MS)
    return () => window.clearInterval(timer)
  }, [follow, status, fetchLatest])

  useEffect(() => {
    if (!follow)
      return
    const onScroll = () => {
      const nextPaused = window.scrollY > PAUSE_SCROLL_PX
      pausedRef.current = nextPaused
      setPaused(nextPaused)
      if (!nextPaused)
        flushBuffered()
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [follow, flushBuffered])

  const unseen = buffered.filter(item => !items.some(known => known.id === item.id)).length

  const loadMore = async () => {
    if (!cursor)
      return
    setLoading(true)
    try {
      const page = await apiRequest<Page>(
        `/api/v1/admin/audit${auditQuery(filters, {
          limit: String(AUDIT_PAGE_SIZE),
          cursor,
        })}`,
      )
      setItems((previous) => {
        const known = new Set(previous.map(item => item.id))
        return [
          ...previous,
          ...page.items.filter(item => !known.has(item.id)),
        ]
      })
      setCursor(page.nextCursor)
      setFailure(null)
    }
    catch (error) {
      setFailure(errorMessage(error))
    }
    finally {
      setLoading(false)
    }
  }

  const exportUrl = `/api/v1/admin/audit/export${auditQuery(filters)}`

  // The export endpoint has no time range, so filter its lines here when one is set.
  const exportRange = async () => {
    setExporting(true)
    try {
      const response = await fetch(exportUrl, { cache: 'no-store' })
      if (!response.ok)
        throw new Error(response.statusText)
      const lines = (await response.text())
        .split('\n')
        .filter(line => line && (JSON.parse(line) as AuditLog).createdAt >= since)
      downloadText('graft-audit.jsonl', lines.map(l => `${l}\n`).join(''), 'application/x-ndjson')
    }
    catch {
      toast.error(t('exportFailed'))
    }
    finally {
      setExporting(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    apply(draft)
  }

  const filtered = Object.values(filters).some(Boolean)

  const exportButton = filters.range
    ? (
        <Button variant="outline" disabled={exporting} onClick={exportRange}>
          {exporting
            ? <LoaderCircle className="animate-spin" aria-hidden />
            : <Download aria-hidden />}
          {t('export')}
        </Button>
      )
    : (
        <Button variant="outline" asChild>
          <a href={exportUrl} download="graft-audit.jsonl">
            <Download aria-hidden />
            {t('export')}
          </a>
        </Button>
      )

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t('title')}
        icon={ScrollText}
        actions={(
          <>
            <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-3 font-medium shadow-xs hover:border-border-strong">
              <Radio
                className={cn('size-4 shrink-0', follow
                  ? 'text-ok'
                  : 'text-faint')}
                aria-hidden
              />
              {t('follow')}
              <Switch checked={follow} onCheckedChange={handleFollowChange} />
            </label>
            {exportButton}
          </>
        )}
      />
      <form onSubmit={submit}>
        <FilterBar>
          {textFilters.map(({ key, width }) => (
            <SearchInput
              key={key}
              value={draft[key]}
              onChange={value => setDraft(d => ({ ...d, [key]: value }))}
              label={t(`filters.${key}`)}
              className={cn('[&_input]:font-data', width)}
            />
          ))}
          <FilterSelect
            label={t('columns.result')}
            allLabel={t('filters.allResults')}
            value={filters.result}
            onChange={result => apply({ ...draft, result: result as AuditFilters['result'] })}
            options={(['ok', 'error'] as const).map(value => ({
              value,
              label: t(`result.${value}`),
            }))}
          />
          <FilterSelect
            label={t('filters.range')}
            allLabel={t('ranges.all')}
            value={filters.range}
            onChange={range => apply({ ...draft, range: range as AuditRange | '' })}
            options={(Object.keys(auditRanges) as AuditRange[]).map(value => ({
              value,
              label: t(`ranges.${value}`),
            }))}
          />
          <div className="flex items-center gap-2">
            <Button type="submit" variant="outline">
              <ListFilter aria-hidden />
              {t('filters.apply')}
            </Button>
            {filtered
              ? (
                  <Button variant="ghost" onClick={() => navigate('/audit')}>
                    <X aria-hidden />
                    {t('filters.clear')}
                  </Button>
                )
              : null}
          </div>
        </FilterBar>
      </form>
      {failure
        ? <Notice tone="bad">{failure}</Notice>
        : null}
      {follow && paused
        ? (
            <div className="sticky top-15 z-20 flex justify-center">
              <Button
                variant="outline"
                size="sm"
                onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              >
                <ArrowUp aria-hidden />
                {t('paused', { count: unseen })}
              </Button>
            </div>
          )
        : null}
      <AuditTable
        items={visible}
        emptyMessage={t(filtered ? 'noMatch' : 'empty')}
        emptyAction={filtered
          ? (
              <Button variant="outline" onClick={() => navigate('/audit')}>
                <X aria-hidden />
                {t('filters.clear')}
              </Button>
            )
          : undefined}
      />
      {cursor && !reachedRangeStart
        ? (
            <Button variant="outline" disabled={loading} onClick={loadMore} className="self-center">
              {loading
                ? <LoaderCircle className="animate-spin" aria-hidden />
                : <ChevronDown aria-hidden />}
              {t('loadMore')}
            </Button>
          )
        : null}
    </div>
  )
}
