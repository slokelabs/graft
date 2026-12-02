import type { ReactNode } from 'react'
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'

type Refresh = {
  version: number
  refresh: () => void
}

const RefreshContext = createContext<Refresh | null>(null)

/** Holds a monotonic counter that data hooks watch to refetch in the background. */
export function RefreshProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion(current => current + 1), [])
  const value = useMemo(() => ({ version, refresh }), [version, refresh])
  return <RefreshContext value={value}>{children}</RefreshContext>
}

function useRefreshContext(): Refresh {
  const value = use(RefreshContext)
  if (!value)
    throw new Error('RefreshProvider is missing')
  return value
}

/** Stable callback that asks every mounted query to refetch. */
export function useRefresh(): () => void {
  return useRefreshContext().refresh
}

export function useRefreshVersion(): number {
  return useRefreshContext().version
}

export type ApiQuery<T> = {
  data: T | undefined
  error: unknown
  /** True only until the first result arrives. */
  loading: boolean
  /** True while refetching with previous data still on screen. */
  refreshing: boolean
  reload: () => void
}

/**
 * Fetches on mount and whenever `deps` or the global refresh version change.
 * Previous data stays visible while a refetch runs (stale-while-revalidate).
 */
export function useApiQuery<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): ApiQuery<T> {
  const { version, refresh } = useRefreshContext()
  const [data, setData] = useState<T | undefined>(undefined)
  const [error, setError] = useState<unknown>(null)
  const [refreshing, setRefreshing] = useState(true)
  const latestRef = useRef(fetcher)
  latestRef.current = fetcher

  const key = [...deps, version]
  const [lastKey, setLastKey] = useState(key)
  if (key.length !== lastKey.length || key.some((item, index) => !Object.is(item, lastKey[index]))) {
    setLastKey(key)
    setRefreshing(true)
  }

  useEffect(() => {
    const controller = new AbortController()
    latestRef.current(controller.signal).then(
      (result) => {
        if (controller.signal.aborted)
          return
        setData(result)
        setError(null)
        setRefreshing(false)
      },
      (cause: unknown) => {
        if (controller.signal.aborted || (cause instanceof DOMException && cause.name === 'AbortError'))
          return
        setError(cause)
        setRefreshing(false)
      },
    )
    return () => controller.abort()
    // eslint-disable-next-line react/exhaustive-deps
  }, [...deps, version])

  return {
    data,
    error,
    loading: data === undefined && error === null,
    refreshing: refreshing && data !== undefined,
    reload: refresh,
  }
}
