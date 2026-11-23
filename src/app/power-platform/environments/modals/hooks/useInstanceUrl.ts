import { useState, useEffect } from 'react'

interface UseInstanceUrlResult {
  resolvedInstanceUrl: string | null
}

export function useInstanceUrl(
  instanceUrl: string | null | undefined,
  environmentId: string | undefined,
): UseInstanceUrlResult {
  const [resolvedInstanceUrl, setResolvedInstanceUrl] = useState<string | null>(instanceUrl ?? null)

  useEffect(() => {
    setResolvedInstanceUrl(instanceUrl ?? null)
  }, [instanceUrl])

  useEffect(() => {
    if (resolvedInstanceUrl || !environmentId) return

    let cancelled = false

    const resolve = async () => {
      try {
        const response = await fetch(
          `/api/power-platform/environments?id=${encodeURIComponent(environmentId)}`,
        )
        const data = await response.json().catch(() => null)
        if (!response.ok) return

        const linked = data?.properties?.linkedEnvironmentMetadata
        const url = linked?.instanceApiUrl || linked?.instanceUrl
        if (!cancelled && typeof url === 'string' && url.trim()) {
          setResolvedInstanceUrl(url)
        }
      } catch {
        // ignore; modal will show that analytics requires instance URL
      }
    }

    resolve()
    return () => { cancelled = true }
  }, [environmentId, resolvedInstanceUrl])

  return { resolvedInstanceUrl }
}
