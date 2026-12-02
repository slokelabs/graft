import type { AuthStatusResponse, OverviewResponse } from '@graft/contract'
import { Navigate, Outlet } from 'react-router'
import { AppShell } from '@/components/graft/app-shell'
import { Problem } from '@/components/graft/problem'
import { InstanceProvider } from '@/components/providers/instance'
import { LiveProvider } from '@/components/providers/live'
import { NowProvider } from '@/components/providers/now'
import { OverviewProvider } from '@/components/providers/overview'
import { useApiQuery } from '@/components/providers/refresh'
import { apiRequest, ApiRequestError } from '@/lib/api-client'

type Session = {
  status: AuthStatusResponse
  overview: OverviewResponse | null
}

async function loadSession(signal: AbortSignal): Promise<Session> {
  const status = await apiRequest<AuthStatusResponse>('/api/v1/auth/status', {
    signal,
    allowUnauthorized: true,
  })
  if (status.needsSetup || !status.authenticated || !status.user)
    return { status, overview: null }
  const overview = await apiRequest<OverviewResponse>('/api/v1/admin/overview', { signal })
  return { status, overview }
}

function Fullscreen({ children }: { children: React.ReactNode }) {
  return <main className="flex min-h-screen p-4">{children}</main>
}

export function ConsoleLayout() {
  const { data, error, reload } = useApiQuery(loadSession, [])

  if (data === undefined) {
    if (error === null)
      return null
    return (
      <Fullscreen>
        <Problem
          kind={error instanceof ApiRequestError && error.status === 0
            ? 'unreachable'
            : 'loadFailed'}
          onRetry={reload}
        />
      </Fullscreen>
    )
  }

  const { status, overview } = data
  if (status.needsSetup)
    return <Navigate to="/setup" replace />
  if (!status.authenticated || !status.user || !overview)
    return <Navigate to="/login" replace />

  return (
    <InstanceProvider publicUrl={status.publicUrl} user={status.user}>
      <NowProvider now={overview.now}>
        <LiveProvider>
          <OverviewProvider overview={overview}>
            <AppShell
              counts={{
                certificates: overview.counts.certificatesAttention,
                hosts: overview.counts.hostsAttention,
              }}
            >
              <Outlet />
            </AppShell>
          </OverviewProvider>
        </LiveProvider>
      </NowProvider>
    </InstanceProvider>
  )
}
