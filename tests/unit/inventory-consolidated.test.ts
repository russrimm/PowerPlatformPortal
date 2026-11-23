import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ENVIRONMENT_RESOURCE, MISSING_FILTER, NOT_APPLICABLE_FILTER, USAGE_RESOURCE,
  consolidatedFiltersSchema, filterLandscapeResources, groupLandscapeResources, inventoryLandscapeMetrics,
  reconcileInventoryRecords, type ConsolidatedSnapshot,
} from '@/lib/power-platform/inventoryConsolidated'
import { inventoryReportHref, inventoryReportSearch, inventoryReportView } from '@/app/power-platform/inventory-reports/inventoryReportView'
import { consolidatedFailureMessage, InventoryConsolidatedResults } from '@/app/power-platform/inventory-reports/components/InventoryConsolidatedReport'
import { inventoryTableRows } from '@/app/power-platform/inventory-reports/inventoryTableView'

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), token: vi.fn(), fetch: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/power-platform/inventoryAccess.server', () => ({ authorizeInventoryTenant: mocks.authorize }))
vi.mock('@/lib/graphClient', () => ({ getPowerPlatformTokenForUser: mocks.token }))
vi.mock('@/lib/graphFetch', () => ({ fetchWithRetry: mocks.fetch }))
import { getConsolidatedInventorySnapshot } from '@/lib/power-platform/inventoryConsolidated.server'

const TENANT = '11111111-1111-4111-8111-111111111111'
const CANVAS = 'microsoft.powerapps/canvasapps'
const FLOW = 'microsoft.powerautomate/cloudflows'
const NOW = Date.parse('2026-11-16T12:00:00Z')
const filters = (input: Record<string, unknown> = {}) => consolidatedFiltersSchema.parse(input)
const row = (id: string, type = CANVAS, extra: Record<string, unknown> = {}) =>
  ({ id, tenantId: TENANT, name: id, type, ...extra })
const page = (data: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  Response.json({ data, resultTruncated: 1, ...extra })

describe('consolidated inventory analysis', () => {
  it('reconciles environments case-insensitively without confusing unknown and false management', () => {
    const { resources } = reconcileInventoryRecords([
      row('env-a', ENVIRONMENT_RESOURCE, { displayName: 'Production', environmentType: 'Production', isManaged: 'False', location: 'Europe', environmentGroupId: 'group-a' }),
      row('app-a', CANVAS, { reportedEnvironmentId: 'ENV-A', isManaged: true, location: 'US' }),
      row('app-b', CANVAS, { reportedEnvironmentId: 'unloaded-env' }),
      row('env-b', ENVIRONMENT_RESOURCE, { isManaged: null }),
      row('env-c', ENVIRONMENT_RESOURCE, { isManaged: '1' }),
      row('group-a', 'microsoft.powerplatform/environmentgroups', { displayName: 'Governed environments' }),
    ])
    expect(resources[1]).toMatchObject({
      environmentName: 'Production', environmentManaged: false, resourceManaged: true,
      environmentRegion: 'Europe', region: 'US', environmentResolved: true,
      environmentGroupName: 'Governed environments',
    })
    expect(resources[2]).toMatchObject({ environmentName: null, environmentManaged: null, environmentResolved: false })
    expect(resources[3].environmentManaged).toBeNull()
    expect(resources[4].environmentManaged).toBe(true)
    expect(filterLandscapeResources(resources, filters({ managed: 'unmanaged' })).map(item => item.id)).toEqual(['env-a', 'app-a'])
  })

  it('keeps usage records in the inventory baseline but does not multiply resources or mistake missing usage for inactivity', () => {
    const result = reconcileInventoryRecords([
      row('app-a'), row('app-a'),
      row('app-b'), row('app-c'), row('connector', 'microsoft.powerplatformconnector/connectors'),
      row('usage-old', USAGE_RESOURCE, { usageResourceId: 'app-a', lastUsed: '2026-01-01T00:00:00Z' }),
      row('usage-new', USAGE_RESOURCE, { usageResourceId: 'app-a', lastUsed: '2026-11-15T00:00:00Z' }),
      row('usage-invalid', USAGE_RESOURCE, { usageResourceId: 'app-b', lastUsed: 'not-a-date' }),
      row('usage-unmatched', USAGE_RESOURCE, { usageResourceId: 'missing', lastUsed: '2026-11-15T00:00:00Z' }),
    ])
    expect(result.duplicateRows).toBe(1)
    expect(result.unmatchedUsageRecords).toBe(1)
    expect(result.resources.find(item => item.id === 'app-a')?.lastUsed).toBe('2026-11-15T00:00:00Z')
    expect(inventoryLandscapeMetrics(result.resources, '30', NOW)).toMatchObject({
      inventoryRecords: 8, resources: 4, usageRecords: 4, active: 1, olderUsage: 0, usageUnknown: 2, usageNotApplicable: 1,
    })
  })

  it('does not attribute ambiguous usage across environments or resource types', () => {
    const result = reconcileInventoryRecords([
      row('/a', CANVAS, { name: 'same-name', reportedEnvironmentId: 'a' }),
      row('/b', CANVAS, { name: 'same-name', reportedEnvironmentId: 'b' }),
      row('/flow', FLOW, { name: 'same-name', reportedEnvironmentId: 'a' }),
      row('/usage-ambiguous', USAGE_RESOURCE, { usageResourceId: 'same-name', lastUsed: '2026-11-15' }),
      row('/usage-specific', USAGE_RESOURCE, {
        usageResourceId: 'same-name', usageResourceType: CANVAS, reportedEnvironmentId: 'A', lastUsed: '2026-11-15',
      }),
    ])
    expect(result.ambiguousUsageRecords).toBe(1)
    expect(result.resources.find(item => item.id === '/a')?.lastUsed).toBe('2026-11-15')
    expect(result.resources.find(item => item.id === '/b')?.lastUsed).toBeNull()
    expect(result.resources.find(item => item.id === '/flow')?.lastUsed).toBeNull()
  })

  it('separates reported ownership, creator attribution, flow proxies, and inapplicable attribution in summaries and drilldowns', () => {
    const { resources } = reconcileInventoryRecords([
      row('owned', CANVAS, { ownerId: 'owner-a', owner: { displayName: 'Owner A' }, createdBy: 'creator-b' }),
      row('flow', FLOW, { ownerId: 'creator-c', createdBy: 'creator-c' }),
      row('missing'),
      row('model', 'microsoft.powerapps/modeldrivenapps'),
      row('connector', 'microsoft.powerplatformconnector/connectors'),
    ])
    expect(inventoryLandscapeMetrics(resources, '30', NOW)).toMatchObject({
      owners: 1, creators: 2, missingOwner: 1, flowCreatorProxy: 1, missingCreator: 2,
    })
    const owners = groupLandscapeResources(resources, 'owners', '30', NOW)
    expect(owners.find(bucket => bucket.label === 'Owner A')).toMatchObject({ resourceCount: 1, filter: { ownerId: 'owner-a' } })
    const notApplicable = owners.find(bucket => bucket.filter.ownerId === NOT_APPLICABLE_FILTER)!
    expect(filterLandscapeResources(resources, filters(notApplicable.filter))).toHaveLength(notApplicable.resourceCount)
    const missing = owners.find(bucket => bucket.filter.ownerId === MISSING_FILTER)!
    expect(filterLandscapeResources(resources, filters(missing.filter)).map(item => item.id)).toEqual(['missing'])
    expect(groupLandscapeResources(resources, 'creators', '30', NOW).find(bucket => bucket.filter.creatorId === 'creator-b'))
      .toMatchObject({ resourceCount: 1 })
  })

  it('retains newly observed resource types and cross-filters the entire loaded scan before grouping', () => {
    const { resources } = reconcileInventoryRecords([
      row('a', 'microsoft.powerplatform/new-type', { location: 'Europe', reportedEnvironmentId: 'env-a', ownerId: 'owner-a' }),
      row('b', CANVAS, { location: 'Europe', reportedEnvironmentId: 'env-b', ownerId: 'owner-a' }),
      row('c', 'microsoft.powerplatform/new-type', { location: 'US', reportedEnvironmentId: 'env-a' }),
    ])
    const selected = filterLandscapeResources(resources, filters({ region: 'europe', ownerId: 'OWNER-A' }))
    const buckets = groupLandscapeResources(selected, 'type-region', '30', NOW)
    expect(buckets).toHaveLength(2)
    expect(buckets.every(bucket => bucket.share === 0.5)).toBe(true)
    for (const bucket of buckets) expect(filterLandscapeResources(resources,
      filters({ region: 'europe', ownerId: 'OWNER-A', ...bucket.filter }))).toHaveLength(bucket.resourceCount)
  })

  it('uses an observed usage feed for a newly reported resource type instead of discarding it as unsupported', () => {
    const { resources } = reconcileInventoryRecords([
      row('new', 'microsoft.powerplatform/new-type'),
      row('usage', USAGE_RESOURCE, { usageResourceId: 'new', lastUsed: '2026-11-15' }),
    ])
    expect(resources[0]).toMatchObject({ usageTracked: true, lastUsed: '2026-11-15' })
    expect(inventoryLandscapeMetrics(resources, '30', NOW)).toMatchObject({ active: 1, usageNotApplicable: 0 })
  })

  it.each([
    ['total-resource-count', 'resource-landscape', 'types'],
    ['resource-count-by-type', 'resource-landscape', 'types'],
    ['resource-by-type-location', 'environment-footprint', 'type-region'],
    ['resource-count-by-region', 'environment-footprint', 'regions'],
    ['resource-count-by-environment', 'environment-footprint', 'environments'],
    ['resources-by-owner', 'ownership-maker-activity', 'owners'],
    ['top-creators', 'ownership-maker-activity', 'creators'],
  ])('restores legacy %s links into the matching consolidated view', (legacy, report, view) => {
    const parsed = inventoryReportView({ report: legacy, tenant: TENANT, environmentId: 'env-a', days: '60' })
    expect(parsed.reportId).toBe(report)
    expect(parsed.initialConsolidatedFilters).toMatchObject({ view, environmentId: 'env-a', days: '60' })
    expect(parsed.initialConsolidatedFiltersError).toBeUndefined()
    const href = inventoryReportHref(report, TENANT, parsed.initialConsolidatedFilters)
    const restored = inventoryReportView(inventoryReportSearch(new URL(href, 'http://localhost').searchParams))
    expect(restored.initialConsolidatedFilters).toEqual(parsed.initialConsolidatedFilters)
  })

  it('rejects repeated, unknown, invalid-window and incompatible-view link filters', () => {
    for (const extra of [{ days: ['30', '60'] }, { days: '366' }, { view: 'creators' }, { unsafe: 'query' }]) {
      expect(inventoryReportView({ report: 'resource-landscape', ...extra }).initialConsolidatedFiltersError).toBeTruthy()
    }
  })
})

describe('consolidated inventory source traversal', () => {
  beforeEach(() => {
    mocks.authorize.mockReset().mockResolvedValue({ tenantId: TENANT })
    mocks.token.mockReset().mockResolvedValue('test-only-token')
    mocks.fetch.mockReset()
  })

  it('pages the authorized tenant, de-duplicates overlaps and reports completed provider coverage', async () => {
    mocks.fetch.mockResolvedValueOnce(page([row('a')], { skipToken: 'next', resultTruncated: 0 }))
      .mockResolvedValueOnce(page([row('a'), row('b')]))
    const result = await getConsolidatedInventorySnapshot('resource-landscape', { tenant: TENANT })
    expect(mocks.authorize).toHaveBeenCalledWith(TENANT)
    expect(result.resources).toHaveLength(2)
    expect(result.coverage).toMatchObject({ complete: true, pages: 2, duplicateRows: 1, returnedRows: 3 })
    const query = JSON.parse(mocks.fetch.mock.calls[1][1].body)
    expect(query.Options).toEqual({ Top: 1000, SkipToken: 'next' })
    expect(query.Clauses[0]).toMatchObject({ FieldName: 'tenantId', Values: [JSON.stringify(TENANT)] })
    expect(query.Clauses.some((clause: Record<string, unknown>) => clause.$type === 'join')).toBe(false)
  })

  it.each([
    [{ resultTruncated: true }, 'provider-truncation'],
    [{ resultTruncated: undefined }, 'not-reported'],
  ])('does not call an unpaged truncated/unknown source complete', async (flags, reason) => {
    mocks.fetch.mockResolvedValue(page([row('a')], flags))
    expect((await getConsolidatedInventorySnapshot('environment-footprint')).coverage).toMatchObject({ complete: false, reason })
  })

  it('bounds large scans with explicit incompleteness rather than silently presenting tenant totals', async () => {
    let number = 0
    mocks.fetch.mockImplementation(async () => page([row(`resource-${++number}`)], { skipToken: `page-${number}`, resultTruncated: true }))
    const result = await getConsolidatedInventorySnapshot('resource-landscape')
    expect(result.coverage).toMatchObject({ complete: false, reason: 'page-limit', pages: 25 })
    expect(result.resources).toHaveLength(25)
  })

  it('fails closed on role denial and a denied later page, instead of returning empty or partial success', async () => {
    mocks.authorize.mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }))
    await expect(getConsolidatedInventorySnapshot('resource-landscape')).rejects.toMatchObject({ status: 403 })
    expect(mocks.fetch).not.toHaveBeenCalled()
    mocks.fetch.mockResolvedValueOnce(page([row('a')], { skipToken: 'next', resultTruncated: true }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(getConsolidatedInventorySnapshot('resource-landscape')).rejects.toMatchObject({ status: 403 })
  })

  it('rejects cross-tenant rows and repeated continuation tokens', async () => {
    mocks.fetch.mockResolvedValueOnce(page([row('a', CANVAS, { tenantId: 'another-tenant' })]))
    await expect(getConsolidatedInventorySnapshot('resource-landscape')).rejects.toMatchObject({ status: 502 })
    mocks.fetch.mockImplementation(async () => page([row('a')], { skipToken: 'repeat', resultTruncated: true }))
    await expect(getConsolidatedInventorySnapshot('resource-landscape')).rejects.toMatchObject({ status: 502 })
  })
})

describe('report presentation', () => {
  it('provides accessible sorting controls for the resource drilldown, not just page navigation', () => {
    const { resources, ...diagnostics } = reconcileInventoryRecords([row('a')])
    const snapshot: ConsolidatedSnapshot = {
      reportId: 'resource-landscape', tenantId: TENANT, retrievedAt: new Date(NOW).toISOString(),
      resources, kql: 'PowerPlatformResources',
      coverage: { complete: true, reason: 'complete', pages: 1, returnedRows: 1, ...diagnostics },
    }
    const markup = renderToStaticMarkup(createElement(InventoryConsolidatedResults, {
      snapshot, reportId: 'resource-landscape', filters: filters({ view: 'resources' }),
      onFiltersChange: () => undefined,
    }))
    expect(markup).toMatch(/<th[^>]*aria-sort="none"><button[^>]*>Resource<span/)
    expect(markup).toMatch(/<th[^>]*aria-sort="none"><button[^>]*>Latest reported usage<span/)
    expect(markup).toContain('all matching loaded records')
  })

  it('renders incomplete counts as loaded inventory, with missing-usage caveats and resource drilldowns', () => {
    const { resources, ...diagnostics } = reconcileInventoryRecords([row('a', CANVAS, { displayName: 'Finance app' })])
    const snapshot: ConsolidatedSnapshot = {
      reportId: 'resource-landscape', tenantId: TENANT, retrievedAt: new Date(NOW).toISOString(),
      resources, kql: 'PowerPlatformResources',
      coverage: { complete: false, reason: 'page-limit', pages: 25, returnedRows: 1, ...diagnostics },
    }
    const markup = renderToStaticMarkup(createElement(InventoryConsolidatedResults, {
      snapshot, reportId: 'resource-landscape', filters: filters(), onFiltersChange: () => undefined,
    }))
    expect(markup).toContain('not tenant totals')
    expect(markup).toContain('No usage record does not mean inactive')
    expect(markup).toContain('Inspect Canvas apps')
    expect(markup).toContain('Export filtered')
  })

  it('keeps denied data actionable instead of treating access denial as zero inventory', () => {
    const message = consolidatedFailureMessage(403, { error: 'AccessDenied' })
    expect(message).toContain('delegated Power Platform API consent')
    expect(message).toContain('No counts can be established')
    expect(consolidatedFailureMessage(401, { error: 'reauth_required', consentRequired: true })).toContain('consent')
  })

  it('does not tell a valid portal session to sign in again for an interactive resource challenge', () => {
    const message = consolidatedFailureMessage(401, {
      error: 'reauth_required', interactionRequired: true, reason: 'obo_failed',
    })
    expect(message).toContain('interactive authentication')
    expect(message).not.toMatch(/consent|sign in again|expired/i)
  })
})

describe('loaded inventory sorting', () => {
  it.each(['asc', 'desc'] as const)('keeps missing and malformed dates last when sorting %s', direction => {
    const data = [
      { id: 'invalid', createdAt: 'not-a-date' }, { id: 'missing', createdAt: null },
      { id: 'old', createdAt: '2025-01-01T00:00:00Z' }, { id: 'new', createdAt: '2026-11-01T00:00:00Z' },
    ]
    const sorted = inventoryTableRows(data, [{ key: 'createdAt', label: 'Created' }], {
      query: '', column: '', sort: { key: 'createdAt', direction },
    }, (record, key) => key === 'createdAt' ? record.createdAt : record.id)
    expect(sorted.map(item => item.row.id)).toEqual(direction === 'asc'
      ? ['old', 'new', 'invalid', 'missing'] : ['new', 'old', 'invalid', 'missing'])
    expect(data.map(item => item.id)).toEqual(['invalid', 'missing', 'old', 'new'])
  })
})
