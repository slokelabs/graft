import type { SseEvent } from '@graft/contract'
import type { ReactNode } from 'react'
import {
  createContext,

  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useRefresh } from '@/components/providers/refresh'

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'stale'

type Listener = (event: SseEvent) => void

type Live = {
  status: LiveStatus
  /** Time of the last message received while connected. */
  lastEventAt: number | null
  subscribe: (listener: Listener) => () => void
}

const LiveContext = createContext<Live | null>(null)

const REFRESH_DEBOUNCE_MS = 600
const STALE_AFTER_MS = 15_000
// The server pings every 25s; silence beyond this means the stream is dead.
const SILENCE_LIMIT_MS = 60_000
const POLL_INTERVAL_MS = 30_000
const RECONNECT_MS = 5_000

export function LiveProvider({ children }: { children: ReactNode }) {
  const refresh = useRefresh()
  const listenersRef = useRef(new Set<Listener>())
  const [status, setStatus] = useState<LiveStatus>('connecting')
  const [lastEventAt, setLastEventAt] = useState<number | null>(null)

  useEffect(() => {
    let source: EventSource | null = null
    let refreshTimer: number | undefined
    let reconnectTimer: number | undefined
    let silenceTimer: number | undefined
    let staleTimer: number | undefined
    let pollTimer: number | undefined
    let interrupted = false
    let disposed = false

    // Batches bursts without postponing, so a steady event stream still refreshes.
    const scheduleRefresh = () => {
      refreshTimer ??= window.setTimeout(() => {
        refreshTimer = undefined
        refresh()
      }, REFRESH_DEBOUNCE_MS)
    }

    // Refresh only when the server answers, so an outage does not blank the page.
    const poll = async () => {
      try {
        const response = await fetch('/api/v1/auth/status', { cache: 'no-store' })
        if (response.ok)
          scheduleRefresh()
      }
      catch {
        // Still unreachable.
      }
    }

    const markConnected = () => {
      window.clearTimeout(staleTimer)
      window.clearInterval(pollTimer)
      staleTimer = undefined
      pollTimer = undefined
      setStatus('live')
      if (interrupted) {
        interrupted = false
        scheduleRefresh()
      }
    }

    const markInterrupted = () => {
      interrupted = true
      window.clearTimeout(silenceTimer)
      setStatus(previous => (previous === 'stale'
        ? 'stale'
        : 'reconnecting'))
      staleTimer ??= window.setTimeout(setStatus, STALE_AFTER_MS, 'stale')
      pollTimer ??= window.setInterval(poll, POLL_INTERVAL_MS)
    }

    const reconnect = () => {
      source?.close()
      source = null
      window.clearTimeout(reconnectTimer)
      reconnectTimer = window.setTimeout(connect, RECONNECT_MS)
    }

    const watchSilence = () => {
      window.clearTimeout(silenceTimer)
      silenceTimer = window.setTimeout(() => {
        markInterrupted()
        reconnect()
      }, SILENCE_LIMIT_MS)
    }

    function connect() {
      if (disposed)
        return
      source = new EventSource('/api/v1/admin/events')
      source.onopen = () => {
        markConnected()
        watchSilence()
      }
      source.onmessage = (message) => {
        let event: SseEvent
        try {
          event = JSON.parse(message.data) as SseEvent
        }
        catch {
          return
        }
        markConnected()
        watchSilence()
        setLastEventAt(Date.now())
        if (event.type === 'ping' || event.type === 'connected')
          return
        for (const listener of listenersRef.current) listener(event)
        scheduleRefresh()
      }
      source.onerror = () => {
        markInterrupted()
        reconnect()
      }
    }

    connect()

    return () => {
      disposed = true
      source?.close()
      window.clearTimeout(refreshTimer)
      window.clearTimeout(reconnectTimer)
      window.clearTimeout(silenceTimer)
      window.clearTimeout(staleTimer)
      window.clearInterval(pollTimer)
    }
  }, [refresh])

  const value = useMemo<Live>(
    () => ({
      status,
      lastEventAt,
      subscribe: (listener) => {
        listenersRef.current.add(listener)
        return () => void listenersRef.current.delete(listener)
      },
    }),
    [status, lastEventAt],
  )

  return <LiveContext value={value}>{children}</LiveContext>
}

export function useLive(): Live {
  const value = use(LiveContext)
  if (!value)
    throw new Error('LiveProvider is missing')
  return value
}

/** Subscribes to server events for the lifetime of the component. */
export function useLiveEvent(listener: Listener): void {
  const { subscribe } = useLive()
  const latestRef = useRef(listener)
  latestRef.current = listener
  const subscribeRef = useRef(subscribe)
  subscribeRef.current = subscribe
  useEffect(() => subscribeRef.current(event => latestRef.current(event)), [])
}
