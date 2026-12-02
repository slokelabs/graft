import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

/**
 * Keeps filters in the query string, so a filtered view can be reloaded or
 * shared. Updates replace the history entry instead of stacking new ones.
 */
export function useUrlFilters<K extends string>(keys: readonly K[]) {
  const [params, setParams] = useSearchParams()
  const values = Object.fromEntries(keys.map(key => [key, params.get(key) ?? ''])) as Record<
    K,
    string
  >

  const set = useCallback(
    (key: K, value: string) => {
      setParams((previous) => {
        const next = new URLSearchParams(previous)
        if (value)
          next.set(key, value)
        else next.delete(key)
        return next
      }, { replace: true })
    },
    [setParams],
  )

  const reset = useCallback(() => setParams({}, { replace: true }), [setParams])

  return { values, set, reset }
}
