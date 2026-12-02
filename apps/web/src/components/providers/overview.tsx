import type { OverviewResponse } from '@graft/contract'
import type { ReactNode } from 'react'
import { createContext, use } from 'react'

const OverviewContext = createContext<OverviewResponse | null>(null)

/** Shares the console overview, fetched once by the layout and kept live. */
export function OverviewProvider({ overview, children }: { overview: OverviewResponse, children: ReactNode }) {
  return <OverviewContext value={overview}>{children}</OverviewContext>
}

export function useOverview(): OverviewResponse {
  const value = use(OverviewContext)
  if (!value)
    throw new Error('OverviewProvider is missing')
  return value
}
