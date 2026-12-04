import type { Http01Store } from '@graft/acme'
import type { SseEvent } from '@graft/contract'
import type { Database } from 'bun:sqlite'
import type { ResolvedConfig } from './config'

/** Broadcasts server-sent events to all connected admin clients. */
export interface SseHub {
  broadcast: (event: SseEvent) => void
  subscribe: (controller: ReadableStreamDefaultController<Uint8Array>) => () => void
}

/** Event pushed to a single enrolled host over its agent SSE stream. */
export interface AgentSseEvent {
  type: 'connected' | 'sync' | 'ping'
  hostId?: string
  certificateId?: string | null
  reason?: string
  timestamp: number
}

/** Broadcasts server-sent events to connected agents, partitioned by host. */
export interface AgentSseHub {
  subscribe: (hostId: string, controller: ReadableStreamDefaultController<Uint8Array>) => () => void
  send: (hostId: string, event: AgentSseEvent) => void
}

/** Shared application context threaded through routes, repos, and services. */
export interface AppContext {
  db: Database
  config: ResolvedConfig
  instanceId: string
  inFlightRenewalJobIds: Set<string>
  startedAt: number
  http01Store: Http01Store
  sse: SseHub
  agentSse: AgentSseHub
}
