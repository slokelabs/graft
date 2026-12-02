import { useEffect } from 'react'

// Active guards, keyed per component so several can coexist.
const guards = new Set<{ message: string }>()

/** Call before programmatic navigation. Returns false if the user chose to stay. */
export function confirmLeave(): boolean {
  const [guard] = guards
  return guard
    // eslint-disable-next-line no-alert
    ? window.confirm(guard.message)
    : true
}

/**
 * Asks for confirmation before leaving while `message` is not null. Covers page
 * unload and in-app links.
 */
export function useLeaveGuard(message: string | null): void {
  useEffect(() => {
    if (!message)
      return
    const guard = { message }
    guards.add(guard)

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey)
        return
      const anchor = (event.target as Element | null)?.closest('a[href]')
      if (!(anchor instanceof HTMLAnchorElement))
        return
      if (anchor.hasAttribute('download') || anchor.target === '_blank')
        return
      const url = new URL(anchor.href, window.location.href)
      if (url.origin === window.location.origin && url.pathname === window.location.pathname)
        return
      // eslint-disable-next-line no-alert
      if (!window.confirm(guard.message)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      guards.delete(guard)
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [message])
}
