'use client'

import { useMemo } from 'react'

import { useApiData } from '@/lib/apiClient'

export interface ConnectorCatalogEntry {
  id?: string
  name?: string
  displayName?: string
  iconUri?: string
  publisher?: string
  tier?: string
  description?: string
}

interface ConnectorCatalogResponse {
  value?: ConnectorCatalogEntry[]
  total?: number
}

export interface ConnectorLookup {
  displayName: string
  iconUri?: string
  publisher?: string
  tier?: string
  name: string
}

/**
 * Loads the tenant connector catalog once and exposes a lookup keyed by both the
 * connector name (`shared_office365`) and its full resource id
 * (`/providers/Microsoft.PowerApps/apis/shared_office365`) so ACP allowlist entries
 * can be rendered with real display names, publishers, tiers, and icons.
 */
export function useConnectorCatalog(options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true
  const { data, isLoading, error } = useApiData<ConnectorCatalogResponse>(
    enabled ? '/api/power-platform/connectors/catalog' : null,
    { dedupingInterval: 600_000 }
  )

  const connectorMap = useMemo(() => {
    const map = new Map<string, ConnectorLookup>()
    for (const connector of data?.value ?? []) {
      const name = connector.name ?? ''
      const entry: ConnectorLookup = {
        name,
        displayName: connector.displayName ?? name,
        iconUri: connector.iconUri,
        publisher: connector.publisher,
        tier: connector.tier,
      }
      if (name) map.set(name.toLowerCase(), entry)
      if (connector.id) map.set(connector.id.toLowerCase(), entry)
    }
    return map
  }, [data])

  const lookup = useMemo(
    () =>
      (connectorIdOrName: string): ConnectorLookup | undefined => {
        if (!connectorIdOrName) return undefined
        const direct = connectorMap.get(connectorIdOrName.toLowerCase())
        if (direct) return direct
        const lastSegment = connectorIdOrName.split('/').filter(Boolean).pop()
        return lastSegment ? connectorMap.get(lastSegment.toLowerCase()) : undefined
      },
    [connectorMap]
  )

  return {
    lookup,
    connectorMap,
    catalogSize: data?.value?.length ?? 0,
    isLoading,
    error,
  }
}
