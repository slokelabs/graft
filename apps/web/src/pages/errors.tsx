import { Problem } from '@/components/graft/problem'

/** Section-level failure that keeps the console shell around it. */
export function ConsoleError() {
  return <Problem kind="loadFailed" onRetry={() => window.location.reload()} />
}

export function ConsoleNotFound() {
  return <Problem kind="notFound" />
}

export function RootError() {
  return (
    <main className="flex min-h-screen p-4">
      <Problem kind="loadFailed" onRetry={() => window.location.reload()} />
    </main>
  )
}

export function RootNotFound() {
  return (
    <main className="flex min-h-screen p-4">
      <Problem kind="notFound" />
    </main>
  )
}
