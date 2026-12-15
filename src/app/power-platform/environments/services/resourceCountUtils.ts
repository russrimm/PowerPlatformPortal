import { summarizeInventoryCounts } from '@/lib/power-platform/inventoryCounts'
import type { ResourceCounts } from '../types'

type InventoryItem = {
  envId?: string
  type?: string
  subType?: string
  resourceCount?: number
}

/**
 * Extract resource counts from tenant-wide inventory for a specific environment ID.
 * With `appsUnavailable`, Power Apps counts are left undefined so a failed app query is never shown as zero.
 */
export function getCountsFromInventoryData(
  inventoryData: InventoryItem[] | null | undefined,
  environmentId: string,
  options: { appsUnavailable?: boolean } = {},
): ResourceCounts | null {
  if (!inventoryData || !Array.isArray(inventoryData)) {
    return null
  }

  const normalizedEnvId = String(environmentId).toLowerCase()

  let envResources = inventoryData.filter((item) => {
    const itemEnvId = String(item.envId || '').toLowerCase()
    return itemEnvId === normalizedEnvId
  })

  if (envResources.length === 0 && normalizedEnvId && !normalizedEnvId.startsWith('default-')) {
    const prefixed = `default-${normalizedEnvId}`
    envResources = inventoryData.filter((item) => {
      const itemEnvId = String(item.envId || '').toLowerCase()
      return itemEnvId === prefixed
    })
  }

  const counts = summarizeInventoryCounts(envResources)
  if (!options.appsUnavailable) return counts
  const { agents, flows, powerPages } = counts
  return { agents, flows, powerPages, appCountsUnavailable: true }
}
