import type { ApiError as ApiErrorShape } from '@graft/contract'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: unknown
  readonly headers?: Record<string, string>

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    headers?: Record<string, string>,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
    this.headers = headers
  }

  toBody(): ApiErrorShape {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details !== undefined
          ? { details: this.details }
          : {}),
      },
    }
  }
}

export const badRequest = (message: string, details?: unknown) => new ApiError(400, 'BAD_REQUEST', message, details)
export const unauthorized = (message = 'Authentication required') => new ApiError(401, 'UNAUTHORIZED', message)
export const forbidden = (message = 'Forbidden') => new ApiError(403, 'FORBIDDEN', message)
export const notFound = (message = 'Not found') => new ApiError(404, 'NOT_FOUND', message)
export const conflict = (code: string, message: string, details?: unknown) => new ApiError(409, code, message, details)
export function tooManyRequests(retryAfterSeconds: number, message = 'Too many attempts') {
  return new ApiError(
    429,
    'RATE_LIMITED',
    message,
    undefined,
    {
      'Retry-After': String(retryAfterSeconds),
    },
  )
}
