import type { User } from '@graft/contract'
import type { ReactNode } from 'react'
import { createContext, use } from 'react'

type Instance = {
  publicUrl: string
  user: User
}

const InstanceContext = createContext<Instance | null>(null)

export function InstanceProvider({ children, ...value }: Instance & { children: ReactNode }) {
  return <InstanceContext value={value}>{children}</InstanceContext>
}

export function useInstance(): Instance {
  const value = use(InstanceContext)
  if (!value)
    throw new Error('InstanceProvider is missing')
  return value
}

export function useCanWrite(): boolean {
  return useInstance().user.role !== 'viewer'
}
