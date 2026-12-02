import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useTranslations } from 'use-intl'
import { useRefresh } from '@/components/providers/refresh'
import { ApiRequestError } from './api-client'
import { splitDuration } from './format'

/** Compact localized duration such as `62d` or `14h`. */
export function useDuration(): (ms: number) => string {
  const t = useTranslations('time')
  return useCallback(
    (ms: number) => {
      const { unit, value } = splitDuration(ms)
      return t(unit, { value })
    },
    [t],
  )
}

/** Turns a failed request into localized text, falling back to the server message. */
export function useErrorMessage(): (error: unknown) => string {
  const t = useTranslations('errors')
  return useCallback(
    (error: unknown) => {
      if (!(error instanceof ApiRequestError))
        return t('generic')
      const key = `codes.${error.code}` as Parameters<typeof t.has>[0]
      if (t.has(key))
        return t(key as 'generic')
      return error.message || t('generic')
    },
    [t],
  )
}

type RunOptions<T> = {
  success?: string
  onSuccess?: (result: T) => void
  onError?: (error: unknown) => void
  refresh?: boolean
}

/** Runs one mutation at a time, with a toast acknowledging the outcome. */
export function useAction() {
  const [pending, setPending] = useState(false)
  const refresh = useRefresh()
  const errorMessage = useErrorMessage()

  const run = useCallback(
    async <T>(action: () => Promise<T>, options: RunOptions<T> = {}) => {
      setPending(true)
      try {
        const result = await action()
        if (options.success)
          toast(options.success)
        options.onSuccess?.(result)
        if (options.refresh !== false)
          refresh()
        return result
      }
      catch (error) {
        if (options.onError)
          options.onError(error)
        else toast.error(errorMessage(error))
        return undefined
      }
      finally {
        setPending(false)
      }
    },
    [refresh, errorMessage],
  )

  return { pending, run }
}

/** Seconds left until `deadline` (epoch ms), ticking once per second. */
export function useCountdown(deadline: number | null): number {
  const subscribe = useCallback((onTick: () => void) => {
    if (deadline === null)
      return () => {}
    const timer = window.setInterval(onTick, 1000)
    return () => window.clearInterval(timer)
  }, [deadline])
  const getSnapshot = useCallback(
    () => deadline === null
      ? 0
      : Math.max(0, Math.ceil((deadline - Date.now()) / 1000)),
    [deadline],
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

/** `/` focuses search, `j`/`k` move, `Enter` opens, `c` creates. */
export function useListKeys(options: {
  count: number
  searchRef: React.RefObject<HTMLInputElement | null>
  onOpen: (index: number) => void
  onCreate?: () => void
}) {
  const { count, searchRef, onOpen, onCreate } = options
  const [selected, setSelected] = useState(-1)

  const [lastCount, setLastCount] = useState(count)
  if (count !== lastCount) {
    setLastCount(count)
    setSelected(index => Math.min(index, count - 1))
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing)
        return
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]'))
        return
      const target = event.target as HTMLElement
      const typing = target.closest('input, textarea, select, [contenteditable="true"]')
      if (typing) {
        if (event.key === 'Escape')
          target.blur()
        return
      }
      if (event.key === '/') {
        event.preventDefault()
        searchRef.current?.focus()
      }
      else if (event.key === 'j' || event.key === 'k') {
        event.preventDefault()
        const step = event.key === 'j'
          ? 1
          : -1
        setSelected(index => Math.max(0, Math.min(count - 1, index + step)))
      }
      else if (event.key === 'Enter' && selected >= 0) {
        // Leave Enter alone when a link or button has focus.
        if (target.closest('a, button'))
          return
        event.preventDefault()
        onOpen(selected)
      }
      else if (event.key === 'c' && onCreate) {
        event.preventDefault()
        onCreate()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    count,
    searchRef,
    onOpen,
    onCreate,
    selected,
  ])

  useEffect(() => {
    if (selected < 0)
      return
    document.querySelector('tr[data-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  return selected
}
