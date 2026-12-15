import {
  isPowerAppsResourceType, summarizePowerAppsFromCountRows, type PowerAppCountSummary, type SummaryCountRow,
} from './powerAppKinds'

export interface InventoryCountRow extends SummaryCountRow {
  envId?: unknown
}

export interface InventoryCounts extends PowerAppCountSummary {
  agents: number
  flows: number
  powerPages: number
}

function count(row: InventoryCountRow): number {
  const value = Number(row.resourceCount)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Totals from `summarize count() by type[, subType, envId]` rows. Power Apps of every type are summed
 * through the shared classifier; agents, flows, and Power Pages keep their existing type matching.
 */
export function summarizeInventoryCounts(rows: readonly InventoryCountRow[]): InventoryCounts {
  const totals = { agents: 0, flows: 0, powerPages: 0 }
  const appRows: InventoryCountRow[] = []

  for (const row of rows) {
    const type = String(row.type ?? '').toLowerCase()
    if (type.includes('powerpages')) totals.powerPages += count(row)
    else if (isPowerAppsResourceType(type)) appRows.push(row)
    else if (type.includes('agent')) totals.agents += count(row)
    else if (type.includes('flow')) totals.flows += count(row)
  }

  return { ...summarizePowerAppsFromCountRows(appRows), ...totals }
}

export type { SummaryCountRow }
