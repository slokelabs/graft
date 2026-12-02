import type { ApiError } from '@graft/contract'

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /** Seconds from the `Retry-After` header, when present. */
    readonly retryAfter: number | null = null,
  ) {
    super(message)
    this.name = 'ApiRequestError'
  }
}

function parseRetryAfter(value: string | null): number | null {
  if (!value)
    return null
  const seconds = Number(value)
  if (Number.isFinite(seconds))
    return Math.max(0, Math.ceil(seconds))
  const date = Date.parse(value)
  return Number.isNaN(date)
    ? null
    : Math.max(0, Math.ceil((date - Date.now()) / 1000))
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  /** Auth endpoints report 401 inline instead of redirecting to sign-in. */
  allowUnauthorized?: boolean
  signal?: AbortSignal
}

/** Same-origin API call; the dev proxy and production host forward `/api/*` to the Graft server. */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, allowUnauthorized = false, signal } = options
  let response: Response
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined
        ? undefined
        : { 'Content-Type': 'application/json' },
      body: body === undefined
        ? undefined
        : JSON.stringify(body),
      signal,
    })
  }
  catch (cause) {
    if (signal?.aborted)
      throw cause
    throw new ApiRequestError(0, 'NETWORK', '')
  }

  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    }
    catch {
      payload = null
    }
  }

  if (!response.ok) {
    if (response.status === 401 && !allowUnauthorized) {
      const { pathname } = window.location
      if (pathname !== '/login' && pathname !== '/setup')
        window.location.assign('/login')
    }
    const error = (payload as ApiError | null)?.error
    throw new ApiRequestError(
      response.status,
      error?.code ?? (response.status >= 500
        ? 'SERVER'
        : 'UNKNOWN'),
      error?.message ?? '',
      error?.details,
      parseRetryAfter(response.headers.get('retry-after')),
    )
  }

  return payload as T
}
