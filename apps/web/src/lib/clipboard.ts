/**
 * Copies text. The Clipboard API requires HTTPS or localhost, so plain HTTP
 * instances fall back to a hidden textarea. Returns false when neither works.
 */
export async function copyText(value: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    }
    catch {
      // Permission denied; try the legacy path below.
    }
  }
  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  // Keep the textarea inside an open dialog so its focus trap does not steal the selection.
  const host = document.activeElement?.closest('[role="dialog"]') ?? document.body
  const previous = document.activeElement as HTMLElement | null
  host.appendChild(textarea)
  textarea.focus()
  textarea.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  }
  catch {
    copied = false
  }
  textarea.remove()
  previous?.focus()
  return copied
}

/** Last resort: select the visible text so the user can copy it by hand. */
export function selectElement(element: HTMLElement | null): void {
  if (!element)
    return
  const selection = window.getSelection()
  if (!selection)
    return
  const range = document.createRange()
  range.selectNodeContents(element)
  selection.removeAllRanges()
  selection.addRange(range)
}

export function downloadText(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
