import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { INVENTORY_REPORT_PRESETS, getInventoryReportPreset } from '@/lib/power-platform/inventoryReportCatalog'
import {
  hasUnsupportedInventoryFilters, inventoryReportFiltersSchema, isMissingRequiredInventoryAsset,
} from '@/lib/power-platform/inventoryReportContracts'
import { FLOW_TRIGGER_PROJECTIONS, readFlowTrigger } from '@/lib/power-platform/inventoryFlowFields'
import { buildInventoryPresetQuery } from '@/lib/power-platform/inventoryReportQueries'
import { LAST_USED_JOIN_CLAUSE } from '@/lib/power-platform-inventory-api'

const TENANT = '00000000-0000-4000-8000-000000000001'
const filters = (overrides: Record<string, unknown> = {}) => inventoryReportFiltersSchema.parse(overrides)
const kql = (reportId: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify(buildInventoryPresetQuery(reportId, TENANT, filters(overrides)).query)

describe('inventory preset reports', () => {
  afterEach(() => vi.restoreAllMocks())

  it('offers the Power Pages, web search, resource landscape and connector operation reports', () => {
    const ids = INVENTORY_REPORT_PRESETS.map(preset => preset.id)
    expect(ids).toEqual(expect.arrayContaining([
      'power-pages-sites', 'power-pages-anonymous-access', 'power-pages-custom-domains', 'power-pages-maintenance-mode',
      'power-pages-recently-created', 'power-pages-by-environment', 'power-pages-by-owner',
      'agents-web-search-enabled', 'resources-by-environment-and-type', 'connector-operations',
    ]))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('queries Power Pages sites with their configuration fields', () => {
    const text = kql('power-pages-sites')
    expect(text).toContain('microsoft.powerpages/sites')
    for (const field of ['properties.provisioningState', 'properties.maintenanceMode', 'properties.customSiteUrl']) {
      expect(text).toContain(field)
    }
    expect(kql('power-pages-maintenance-mode')).toContain('maintenanceMode == true')
    expect(kql('power-pages-anonymous-access')).toContain('anonymousAccessAllowed == true')
  })

  it('reads the web search knowledge flag from the camel-case wire path', () => {
    expect(kql('agents-web-search-enabled')).toContain('properties.isWebSearchEnabledForKnowledge')
  })

  it('applies search and created-date filters as quoted literals, never as query syntax', () => {
    const built = buildInventoryPresetQuery('inventory-explorer', TENANT, filters({
      search: `x") or 1==1 //`, createdAfter: '2026-01-02', createdBefore: '2026-02-03',
    }))
    const text = JSON.stringify(built.query)
    expect(text).toContain('datetime(2026-01-02)')
    expect(text).toContain("datetime_add('day', 1, datetime(2026-02-03))")
    expect(text).not.toMatch(/[^\\]"\) or 1==1/)
    expect(() => filters({ createdAfter: "2026-01-01') or 1==1" })).toThrow()
  })

  it('includes the connector catalog, whose rows carry an empty tenant ID, only when connectors are selected', () => {
    expect(buildInventoryPresetQuery('inventory-explorer', TENANT, filters({ resourceType: 'microsoft.powerplatformconnector/connectors' })).allowEmptyTenant).toBe(true)
    expect(buildInventoryPresetQuery('inventory-explorer', TENANT, filters()).allowEmptyTenant).toBe(false)
  })

  it('expands one row per connector operation and waits for an asset', () => {
    const preset = getInventoryReportPreset('connector-operations')!
    expect(isMissingRequiredInventoryAsset(preset, filters())).toBe(true)
    expect(isMissingRequiredInventoryAsset(preset, filters({ asset: 'shared_sharepointonline' }))).toBe(false)

    const built = buildInventoryPresetQuery('connector-operations', TENANT, filters({ asset: 'shared_sharepointonline' }))
    const rows = built.mapRow!({
      id: 'i', tenantId: '', connectorId: 'shared_sharepointonline', resourceName: 'SharePoint',
      operations: [{ operationId: 'GetItems', displayName: 'Get items', method: 'GET' }, { operationId: 'PostItem', method: 'POST' }],
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ operationId: 'GetItems', operationName: 'Get items', method: 'GET' })
    expect(built.rowCountPreserved).toBe(false)
  })

  it('rejects a filter a preset does not support', () => {
    const preset = getInventoryReportPreset('power-pages-sites')!
    expect(hasUnsupportedInventoryFilters(preset, ['search'])).toBe(true)
    expect(hasUnsupportedInventoryFilters(getInventoryReportPreset('inventory-explorer')!, ['search', 'createdAfter'])).toBe(false)
  })
})

describe('flow trigger fields', () => {
  it('reads the live object shape of properties.trigger and the documented string shape', () => {
    expect(readFlowTrigger({ trigger: { connectorId: 'shared_sharepointonline', operationId: 'OnNewItem' }, flowTriggerType: 'Automated' }))
      .toEqual({ connectorId: 'shared_sharepointonline', operationId: 'OnNewItem', kind: 'Automated' })
    expect(readFlowTrigger({ trigger: 'shared_office365', triggerOperation: 'SendEmail' }))
      .toEqual({ connectorId: 'shared_office365', operationId: 'SendEmail', kind: '' })
    expect(FLOW_TRIGGER_PROJECTIONS).toContain('triggerType = triggerKind')
  })
})

describe('last used join', () => {
  it('matches both names the live inventory uses for usage records', () => {
    expect(JSON.stringify(LAST_USED_JOIN_CLAUSE)).toContain('microsoft.powerplatformusage/usagerecords')
    expect(JSON.stringify(LAST_USED_JOIN_CLAUSE)).toContain('microsoft.powerplatformusage/usages')
  })
})
