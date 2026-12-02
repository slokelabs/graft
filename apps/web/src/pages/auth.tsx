import type { AuthStatusResponse } from '@graft/contract'
import { Navigate, Outlet } from 'react-router'
import { useTranslations } from 'use-intl'
import { GraftBrand } from '@/components/graft/graphics'
import { Problem } from '@/components/graft/problem'
import { useApiQuery } from '@/components/providers/refresh'
import { LoginForm } from '@/features/auth/login-form'
import { SetupForm } from '@/features/auth/setup-form'
import { apiRequest } from '@/lib/api-client'
import { useDocumentTitle } from '@/lib/document-title'

/** Faint architectural hairline grid; monochrome and fully decorative. */
function Backdrop() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 text-foreground opacity-[0.04]"
      style={{
        maskImage: 'radial-gradient(ellipse at 50% 40%, black 0%, black 45%, transparent 85%)',
        WebkitMaskImage: 'radial-gradient(ellipse at 50% 40%, black 0%, black 45%, transparent 85%)',
      }}
    >
      <svg className="size-full" aria-hidden>
        <defs>
          <pattern id="auth-grid" width="32" height="32" patternUnits="userSpaceOnUse">
            <path d="M32 0H0V32" fill="none" stroke="currentColor" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#auth-grid)" />
      </svg>
    </div>
  )
}

export function AuthLayout() {
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-12">
      <Backdrop />
      <div className="relative flex w-full max-w-[400px] flex-col gap-6">
        <div className="flex justify-center">
          <GraftBrand size="lg" />
        </div>
        <Outlet />
      </div>
    </main>
  )
}

function useAuthStatus() {
  return useApiQuery(
    signal => apiRequest<AuthStatusResponse>('/api/v1/auth/status', { signal, allowUnauthorized: true }),
    [],
  )
}

export function LoginPage() {
  const t = useTranslations('login')
  useDocumentTitle(t('title'))
  const { data: status, error } = useAuthStatus()
  if (status === undefined) {
    return error === null
      ? null
      : <Problem kind="unreachable" />
  }
  if (status.needsSetup)
    return <Navigate to="/setup" replace />
  if (status.authenticated)
    return <Navigate to="/" replace />
  return <LoginForm publicUrl={status.publicUrl} />
}

export function SetupPage() {
  const t = useTranslations('setup')
  useDocumentTitle(t('title'))
  const { data: status, error } = useAuthStatus()
  if (status === undefined) {
    return error === null
      ? null
      : <Problem kind="unreachable" />
  }
  if (!status.needsSetup)
    return <Navigate to={status.authenticated ? '/' : '/login'} replace />
  // Suggest the address this page was opened on.
  return <SetupForm defaultPublicUrl={window.location.origin} />
}
