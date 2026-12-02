import type { CliConfigOverrides } from '../config'
import { AgentApiError, AgentClient } from '../client'
import { loadConfigWithOverrides, resolveAuthToken } from '../config'
import { parseDurationMs } from '../duration'
import { executePull, printPullResult } from './pull'

const SSE_RECONNECT_BACKOFF_MS = [1000, 2000, 5000, 15_000, 30_000] as const

export interface DaemonOptions extends CliConfigOverrides {
  interval?: string
  push?: boolean
  signal?: AbortSignal
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function runDaemonCommand(options: DaemonOptions = {}): Promise<void> {
  // Loaded once: stdin ("--config -") cannot be read again on later ticks.
  const loaded = await loadConfigWithOverrides(options)
  const { config } = loaded
  const intervalStr = options.interval ?? config.poll_interval
  const intervalMs = parseDurationMs(intervalStr)
  const pushEnabled = options.push !== false

  if (options.signal?.aborted) {
    return
  }

  let stopping = false
  const isStopping = () => stopping
  let timer: ReturnType<typeof setTimeout> | null = null
  let pullInFlight: Promise<void> | null = null
  let pendingTrailingPull = false
  const sseAbortController = new AbortController()
  let sseLoopPromise: Promise<void> | null = null

  const runOnce = async () => {
    const started = new Date().toISOString()
    console.log(`[${started}] Starting certificate pull...`)
    try {
      const result = await executePull({ loaded })
      printPullResult(result)
      if (!result.ok) {
        console.error(`[${new Date().toISOString()}] Pull completed with errors`)
      }
    }
    catch (err) {
      const msg = err instanceof Error
        ? err.message
        : String(err)
      console.error(`[${new Date().toISOString()}] Pull failed: ${msg}`)
    }
  }

  const triggerPull = (): Promise<void> => {
    if (stopping) {
      return pullInFlight ?? Promise.resolve()
    }
    if (pullInFlight) {
      pendingTrailingPull = true
      return pullInFlight
    }

    pullInFlight = (async () => {
      try {
        do {
          pendingTrailingPull = false
          if (stopping) {
            break
          }
          await runOnce()
        } while (pendingTrailingPull && !isStopping())
      }
      finally {
        pullInFlight = null
      }
    })()

    return pullInFlight
  }

  const runSseLoop = async () => {
    const client = new AgentClient(config.server_url)
    let attempt = 0

    while (!isStopping() && !sseAbortController.signal.aborted) {
      let receivedEvent = false
      const connectedAt = Date.now()
      try {
        const token = await resolveAuthToken(config)
        await client.subscribeAgentEvents(token, sseAbortController.signal, (event) => {
          receivedEvent = true
          attempt = 0
          if (event.type === 'sync' && !stopping) {
            console.log(
              `[${new Date().toISOString()}] Received sync event${event.certificateId
                ? ` (${event.certificateId})`
                : ''}, triggering pull...`,
            )
            void triggerPull().catch(() => {
              // runOnce already logs pull failures. Swallow so a burst of SSE
              // triggers cannot surface as an unhandled rejection.
            })
          }
        })

        if (stopping || sseAbortController.signal.aborted) {
          break
        }

        if (receivedEvent || Date.now() - connectedAt >= 30_000) {
          attempt = 0
        }
        const delayMs = SSE_RECONNECT_BACKOFF_MS[Math.min(attempt, SSE_RECONNECT_BACKOFF_MS.length - 1)]!
        attempt += 1
        console.log(
          `[${new Date().toISOString()}] SSE stream disconnected; reconnecting in ${Math.round(delayMs / 1000)}s...`,
        )
        await sleepWithSignal(delayMs, sseAbortController.signal)
      }
      catch (err) {
        if (stopping || sseAbortController.signal.aborted) {
          break
        }
        if (err instanceof AgentApiError && err.status === 401) {
          console.error(
            `[${new Date().toISOString()}] SSE push disabled due to 401 Unauthorized (${err.message}); continuing periodic polling.`,
          )
          break
        }

        const msg = err instanceof Error
          ? err.message
          : String(err)
        const delayMs = SSE_RECONNECT_BACKOFF_MS[Math.min(attempt, SSE_RECONNECT_BACKOFF_MS.length - 1)]!
        attempt += 1
        console.error(
          `[${new Date().toISOString()}] SSE stream error (${msg}); reconnecting in ${Math.round(delayMs / 1000)}s...`,
        )
        await sleepWithSignal(delayMs, sseAbortController.signal)
      }
    }
  }

  console.log(
    `Graft daemon started (interval: ${intervalStr}, push: ${pushEnabled ? 'enabled' : 'disabled'}). Press Ctrl+C to stop.`,
  )

  await new Promise<void>((resolve) => {
    let onSignal: ((signal: NodeJS.Signals) => void) | undefined
    let onAbort: (() => void) | undefined

    const shutdown = (reason: string) => {
      if (stopping) {
        return
      }
      stopping = true
      console.log(`\nReceived ${reason}, shutting down daemon...`)
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      sseAbortController.abort()

      const pending: Array<Promise<unknown>> = []
      if (pullInFlight) {
        pending.push(pullInFlight)
      }
      if (sseLoopPromise) {
        pending.push(sseLoopPromise)
      }

      const finish = () => {
        if (onSignal) {
          process.off('SIGINT', onSignal)
          process.off('SIGTERM', onSignal)
        }
        if (onAbort) {
          options.signal?.removeEventListener('abort', onAbort)
        }
        resolve()
      }

      if (pending.length > 0) {
        void Promise.allSettled(pending).then(finish)
      }
      else {
        finish()
      }
    }

    onSignal = (signal: NodeJS.Signals) => {
      shutdown(signal)
    }

    onAbort = () => {
      shutdown('abort signal')
    }

    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
    options.signal?.addEventListener('abort', onAbort, { once: true })

    const scheduleNextPoll = () => {
      if (stopping) {
        return
      }
      if (timer) {
        clearTimeout(timer)
      }
      timer = setTimeout(() => {
        timer = null
        void triggerPull()
          .catch(() => {
            // runOnce already logs pull failures.
          })
          .finally(() => {
            scheduleNextPoll()
          })
      }, intervalMs)
    }

    if (pushEnabled) {
      sseLoopPromise = runSseLoop()
        .catch((err: unknown) => {
          if (!isStopping()) {
            const msg = err instanceof Error
              ? err.message
              : String(err)
            console.error(`[${new Date().toISOString()}] SSE loop stopped: ${msg}`)
          }
        })
        .finally(() => {
          sseLoopPromise = null
        })
    }

    void triggerPull()
      .catch(() => {
        // runOnce already logs pull failures.
      })
      .finally(() => {
        scheduleNextPoll()
      })
  })
}
