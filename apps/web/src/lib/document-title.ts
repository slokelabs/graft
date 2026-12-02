import { useEffect } from 'react'

/** Sets the browser tab title to `<title> · Graft`, or just `Graft`. */
export function useDocumentTitle(title?: string): void {
  useEffect(() => {
    document.title = title
      ? `${title} · Graft`
      : 'Graft'
  }, [title])
}
