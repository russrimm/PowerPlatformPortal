type InventoryItem = {
  envId?: string
  type?: string
  resourceCount?: number
}

/**
 * Extract resource counts from tenant-wide inventory for a specific environment ID.
 */
export function getCountsFromInventoryData(inventoryData: InventoryItem[] | null | undefined, environmentId: string) {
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

  const counts = { canvasApps: 0, modelDrivenApps: 0, agents: 0, flows: 0, powerPages: 0 }

  envResources.forEach((item) => {
    const type = String(item.type || '').toLowerCase()
    const count = Number(item.resourceCount) || 0

    if (type.includes('canvasapp')) {
      counts.canvasApps = count
    } else if (type.includes('modeldriven')) {
      counts.modelDrivenApps = count
    } else if (type.includes('agent')) {
      counts.agents = count
    } else if (type.includes('powerpages')) {
      counts.powerPages = count
    } else if (type.includes('cloudflow') || type.includes('flow')) {
      counts.flows = count
    }
  })

  return counts
}
