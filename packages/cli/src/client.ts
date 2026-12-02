import type { AgentBundleResponse, AgentConfigResponse, AgentEnrollRequest, AgentEnrollResponse, AgentStatusReport } from '@graft/contract'
import {

  AgentBundleResponseSchema,

  AgentConfigResponseSchema,

  AgentEnrollResponseSchema,

  ApiErrorSchema,
} from '@graft/contract'
import { normalizeServerUrl } from './config'
import { AGENT_VERSION } from './version'

export class AgentApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'AgentApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

async function parseErrorResponse(res: Response): Promise<AgentApiError> {
  let bodyText = ''
  try {
    bodyText = await res.text()
  }
  catch {
    // ignore read error
  }

  if (bodyText) {
    try {
      const json: unknown = JSON.parse(bodyText)
      const parsed = ApiErrorSchema.safeParse(json)
      if (parsed.success) {
        return new AgentApiError(
          res.status,
          parsed.data.error.code,
          parsed.data.error.message,
          parsed.data.error.details,
        )
      }
    }
    catch {
      // not JSON
    }
  }

  return new AgentApiError(
    res.status,
    `HTTP_${res.status}`,
    bodyText
      ? `HTTP ${res.status}: ${bodyText.slice(0, 300)}`
      : `HTTP ${res.status} ${res.statusText}`,
  )
}

function defaultHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Accept': 'application/json',
    'User-Agent': `graft-cli/${AGENT_VERSION}`,
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  return headers
}

export type BundleFetchResult
  = | { status: 304, etag: string | null }
    | { status: 200, etag: string | null, bundle: AgentBundleResponse }

export interface HealthResult {
  ok: boolean
  status: number
  version?: string
}

export interface AgentEvent {
  type: string
  certificateId?: string
  reason?: string
  timestamp: number
}

function parseSseDataFrame(frame: string): AgentEvent | null {
  const dataLines: string[] = []
  for (const rawLine of frame.split('\n')) {
    const line = rawLine.endsWith('\r')
      ? rawLine.slice(0, -1)
      : rawLine
    if (!line || line.startsWith(':')) {
      continue
    }
    if (line.startsWith('data:')) {
      const value = line.startsWith('data: ')
        ? line.slice(6)
        : line.slice(5)
      dataLines.push(value)
    }
  }
  if (dataLines.length === 0) {
    return null
  }
  const payload = dataLines.join('\n').trim()
  if (!payload) {
    return null
  }
  try {
    const parsed = JSON.parse(payload) as Partial<AgentEvent>
    if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
      return {
        type: parsed.type,
        certificateId: typeof parsed.certificateId === 'string'
          ? parsed.certificateId
          : undefined,
        reason: typeof parsed.reason === 'string'
          ? parsed.reason
          : undefined,
        timestamp: typeof parsed.timestamp === 'number'
          ? parsed.timestamp
          : Date.now(),
      }
    }
  }
  catch {
    // Ignore non-JSON SSE frames
  }
  return null
}

export class AgentClient {
  readonly baseUrl: string
  private readonly defaultToken?: string

  constructor(serverUrl: string, defaultToken?: string) {
    this.baseUrl = normalizeServerUrl(serverUrl)
    this.defaultToken = defaultToken
  }

  async checkHealth(): Promise<HealthResult> {
    const res = await fetch(`${this.baseUrl}/health`, {
      method: 'GET',
      headers: defaultHeaders(),
    })
    let version: string | undefined
    let ok = res.ok
    try {
      const json = (await res.json()) as { ok?: boolean, version?: string }
      if (typeof json.ok === 'boolean')
        ok = res.ok && json.ok
      if (typeof json.version === 'string')
        version = json.version
    }
    catch {
      // ignore non-json health body
    }
    return { ok, status: res.status, version }
  }

  async enroll(enrollmentToken: string, body: AgentEnrollRequest): Promise<AgentEnrollResponse> {
    const res = await fetch(`${this.baseUrl}/api/v1/agent/enroll`, {
      method: 'POST',
      headers: {
        ...defaultHeaders(enrollmentToken),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

    if (!res.ok) {
      throw await parseErrorResponse(res)
    }

    const json: unknown = await res.json()
    return AgentEnrollResponseSchema.parse(json)
  }

  async getConfig(hostToken: string): Promise<AgentConfigResponse> {
    const res = await fetch(`${this.baseUrl}/api/v1/agent/config`, {
      method: 'GET',
      headers: defaultHeaders(hostToken),
    })

    if (!res.ok) {
      throw await parseErrorResponse(res)
    }

    const json: unknown = await res.json()
    return AgentConfigResponseSchema.parse(json)
  }

  async getBundle(
    hostToken: string,
    certId: string,
    ifNoneMatch?: string,
  ): Promise<BundleFetchResult> {
    const headers = defaultHeaders(hostToken)
    if (ifNoneMatch) {
      const normalized = ifNoneMatch.startsWith('"') && ifNoneMatch.endsWith('"')
        ? ifNoneMatch
        : `"${ifNoneMatch}"`
      headers['If-None-Match'] = normalized
    }

    const res = await fetch(
      `${this.baseUrl}/api/v1/agent/certificates/${encodeURIComponent(certId)}/bundle`,
      {
        method: 'GET',
        headers,
      },
    )

    if (res.status === 304) {
      return {
        status: 304,
        etag: res.headers.get('etag'),
      }
    }

    if (!res.ok) {
      throw await parseErrorResponse(res)
    }

    const json: unknown = await res.json()
    const bundle = AgentBundleResponseSchema.parse(json)
    return {
      status: 200,
      etag: res.headers.get('etag'),
      bundle,
    }
  }

  async reportStatus(hostToken: string, report: AgentStatusReport): Promise<{ ok: boolean }> {
    const res = await fetch(`${this.baseUrl}/api/v1/agent/status`, {
      method: 'POST',
      headers: {
        ...defaultHeaders(hostToken),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(report),
    })

    if (!res.ok) {
      throw await parseErrorResponse(res)
    }

    const json = (await res.json()) as { ok?: boolean }
    return { ok: json.ok !== false }
  }

  async subscribeAgentEvents(
    hostToken: string,
    signal: AbortSignal,
    onEvent: (event: AgentEvent) => void,
  ): Promise<void>
  async subscribeAgentEvents(
    signal: AbortSignal,
    onEvent: (event: AgentEvent) => void,
  ): Promise<void>
  async subscribeAgentEvents(
    tokenOrSignal: string | AbortSignal,
    signalOrOnEvent: AbortSignal | ((event: AgentEvent) => void),
    maybeOnEvent?: (event: AgentEvent) => void,
  ): Promise<void> {
    let hostToken: string
    let signal: AbortSignal
    let onEvent: (event: AgentEvent) => void

    if (typeof tokenOrSignal === 'string') {
      hostToken = tokenOrSignal
      signal = signalOrOnEvent as AbortSignal
      onEvent = maybeOnEvent!
    }
    else {
      if (!this.defaultToken) {
        throw new Error('Host token is required to subscribe to agent events')
      }
      hostToken = this.defaultToken
      signal = tokenOrSignal
      onEvent = signalOrOnEvent as (event: AgentEvent) => void
    }

    if (signal.aborted) {
      return
    }

    let res: Response
    try {
      res = await fetch(`${this.baseUrl}/api/v1/agent/events`, {
        method: 'GET',
        headers: {
          ...defaultHeaders(hostToken),
          'Accept': 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
        signal,
      })
    }
    catch (err) {
      if (signal.aborted) {
        return
      }
      throw err
    }

    if (!res.ok) {
      throw await parseErrorResponse(res)
    }

    if (!res.body) {
      throw new Error('SSE stream response has no body')
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    const onAbort = () => {
      void reader.cancel().catch(() => {})
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const flushBuffer = () => {
      while (true) {
        const sepIndex = buffer.indexOf('\n\n')
        if (sepIndex === -1) {
          break
        }
        const frame = buffer.slice(0, sepIndex)
        buffer = buffer.slice(sepIndex + 2)
        const event = parseSseDataFrame(frame)
        if (event) {
          onEvent(event)
        }
      }
    }

    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        if (value) {
          buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n')
          flushBuffer()
        }
      }

      if (!signal.aborted) {
        const tail = decoder.decode()
        if (tail) {
          buffer = (buffer + tail).replace(/\r\n/g, '\n')
          flushBuffer()
        }
      }
    }
    catch (err) {
      if (signal.aborted) {
        return
      }
      throw err
    }
    finally {
      signal.removeEventListener('abort', onAbort)
      await reader.cancel().catch(() => {})
    }
  }
}
