import { useState, useEffect } from 'react'
import type { ConnectionRefMap } from '../types/botTypes'

interface UseConnectionReferencesResult {
  connectionRefMap: ConnectionRefMap
  connectionRefLoading: boolean
}

export function useConnectionReferences(
  instanceUrl: string | null | undefined,
): UseConnectionReferencesResult {
  const [connectionRefMap, setConnectionRefMap] = useState<ConnectionRefMap>({})
  const [connectionRefLoading, setConnectionRefLoading] = useState(false)

  useEffect(() => {
    if (!instanceUrl) return
    setConnectionRefLoading(true)
    fetch(
      `/api/power-platform/dataverse/connection-references?instanceUrl=${encodeURIComponent(instanceUrl)}`,
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data === 'object' && !data.error) {
          setConnectionRefMap(data as ConnectionRefMap)
        }
      })
      .catch(() => { /* non-fatal */ })
      .finally(() => setConnectionRefLoading(false))
  }, [instanceUrl])

  return { connectionRefMap, connectionRefLoading }
}
