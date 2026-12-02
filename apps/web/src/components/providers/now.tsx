import type { ReactNode } from 'react'
import { createContext, use, useEffect, useState } from 'react'

const NowContext = createContext<number | null>(null)

/**
 * Starts from the server clock so the first client render matches the server,
 * then advances by elapsed time. Browser clock skew never affects labels.
 */
export function NowProvider({ now, children }: { now: number, children: ReactNode }) {
  const [current, setCurrent] = useState(now)

  const [lastNow, setLastNow] = useState(now)
  if (now !== lastNow) {
    setLastNow(now)
    setCurrent(now)
  }

  useEffect(() => {
    const received = Date.now()
    const timer = window.setInterval(() => setCurrent(now + (Date.now() - received)), 15_000)
    return () => window.clearInterval(timer)
  }, [now])

  return <NowContext value={current}>{children}</NowContext>
}

export function useNow(): number {
  const value = use(NowContext)
  if (value === null)
    throw new Error('NowProvider is missing')
  return value
}
