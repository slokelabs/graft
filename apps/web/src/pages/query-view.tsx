import type { ReactNode } from 'react'
import type { ApiQuery } from '@/components/providers/refresh'
import { Problem } from '@/components/graft/problem'
import { apiRequest, ApiRequestError } from '@/lib/api-client'

/** Builds an abortable GET for `useApiQuery`. */
export function get<T>(path: string) {
  return (signal: AbortSignal) => apiRequest<T>(path, { signal })
}

type QueryViewProps<T> = {
  query: ApiQuery<T>
  /** Shown only before the first result; later refetches keep the old data. */
  skeleton?: ReactNode
  children: (data: T) => ReactNode
}

/** Maps a query to loading, 404, failure or content. */
export function QueryView<T>({ query, skeleton = null, children }: QueryViewProps<T>) {
  const { data, error, reload } = query
  if (error instanceof ApiRequestError && error.status === 404)
    return <Problem kind="notFound" />
  if (data !== undefined)
    return <>{children(data)}</>
  if (error !== null)
    return <Problem kind="loadFailed" onRetry={reload} />
  return <>{skeleton}</>
}
