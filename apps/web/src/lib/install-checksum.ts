import { useEffect, useState } from 'react'

let cached: Promise<string | null> | undefined

/** Digest of the installer this instance serves, for manual verification. */
function loadChecksum(): Promise<string | null> {
  cached ??= (async () => {
    try {
      if (!window.crypto?.subtle)
        return null
      const response = await fetch('/install.sh', {
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      })
      if (!response.ok)
        return null
      const digest = await window.crypto.subtle.digest('SHA-256', await response.arrayBuffer())
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    }
    catch {
      return null
    }
  })()
  return cached
}

/** `undefined` while computing, `null` when unavailable. */
export function useInstallChecksum(): string | null | undefined {
  const [checksum, setChecksum] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let active = true
    void loadChecksum().then((value) => {
      if (active)
        setChecksum(value)
    })
    return () => {
      active = false
    }
  }, [])
  return checksum
}
