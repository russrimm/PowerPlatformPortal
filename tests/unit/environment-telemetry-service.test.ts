import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  environments: vi.fn(), dataExport: vi.fn(), components: vi.fn(), probe: vi.fn(), resolve: vi.fn(), run: vi.fn(), token: vi.fn(),
  readCached: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string) => prefix,
  cache5min: <T,>(_key: string, load: () => Promise<T>) => load(),
  keyForRefresh: async (key: string) => key,
  readCachedValue: mocks.readCached,
}))
vi.mock('@/lib/appInsightsQuery', () => ({
  AppInsightsAccessError: class AppInsightsAccessError extends Error { readonly status = 403 },
  toRowObjects: (result: { tables: { columns: { name: string }[]; rows: unknown[][] }[] }) =>
    (result.tables[0]?.rows ?? []).map((row) => Object.fromEntries(result.tables[0].columns.map((column, index) => [column.name, row[index]]))),
}))
vi.mock('@/lib/power-platform/environment-telemetry/sources.server', () => ({
  listEnvironments: mocks.environments,
  fetchDataExportPackages: mocks.dataExport,
  listComponents: mocks.components,
  probeComponent: mocks.probe,
  resolveByInstrumentationKey: mocks.resolve,
  runQuery: mocks.run,
  assertLogAnalyticsAccessToken: mocks.token,
  TelemetrySourceError: class TelemetrySourceError extends Error {
    constructor(readonly kind: 'forbidden' | 'unavailable', message: string) { super(message) }
  },
}))

import { AppInsightsAccessError } from '@/lib/appInsightsQuery'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import type { DataExportPackage, EnvironmentRef } from '@/lib/power-platform/environment-telemetry/discovery'
import {
  TelemetryRequestError, buildDrilldown, buildOverview,
} from '@/lib/power-platform/environment-telemetry/service.server'
import { TelemetrySourceError } from '@/lib/power-platform/environment-telemetry/sources.server'

const SUB = '11111111-2222-4333-8444-555555555555'
const component = (name: string) => `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/microsoft.insights/components/${name}`
const guid = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`
const env = (n: number, extra: Partial<EnvironmentRef> = {}): EnvironmentRef => ({
  environmentId: guid(n), displayName: `Env ${String(n).padStart(2, '0')}`, sku: 'Production', isManaged: true,
  organizationId: `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`, instanceHost: `org${n}.crm3.dynamics.com`, ...extra,
})
const pkg = (n: number, sink = 'appi-prod'): DataExportPackage => ({
  id: `pkg-${n}`, provider: 'dataverse', label: 'Dataverse', environments: [{ environmentId: guid(n), organizationId: null }],
  sink: { resourceId: component(sink), name: sink, instrumentationKey: null },
  scenarios: [{ name: 'Inbound API Requests', state: 'Connected', lastRunOn: null }],
})
const okProbe = (name: string, host: string, operations = 500, failed = 5) => ({
  resourceId: component(name), name, status: 'ok' as const, truncated: false, deniedTables: [],
  rows: [{ provider: 'dataverse' as const, keyKind: 'host' as const, envKey: host, operations, failed, p95Ms: 200, lastSeen: '2026-12-02T10:00:00Z' }],
})
const table = (columns: string[], rows: unknown[][]) => ({ tables: [{ columns: columns.map((name) => ({ name, type: 'string' })), rows }] })

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset())
  mocks.token.mockResolvedValue(undefined)
  mocks.readCached.mockResolvedValue(undefined)
  mocks.dataExport.mockResolvedValue({ status: 'unavailable', note: 'not read' })
  mocks.components.mockResolvedValue({ components: [], truncated: false })
  mocks.resolve.mockResolvedValue(null)
})

describe('overview', () => {
  it('uses configured Data export destinations and probes each distinct component once', async () => {
    mocks.environments.mockResolvedValue([env(1), env(2), env(3)])
    mocks.dataExport.mockResolvedValue({ status: 'ok', packages: [pkg(1), pkg(2)] })
    mocks.probe.mockImplementation(async (candidate: { name: string }) => okProbe(candidate.name, 'org1.crm3.dynamics.com'))

    const overview = await buildOverview(null, '7d')
    expect(overview.discovery).toMatchObject({ basis: 'dataExport', observed: null, dataExport: { status: 'ok', confidence: 'undocumented' } })
    expect(mocks.probe).toHaveBeenCalledTimes(1)
    expect(mocks.components).not.toHaveBeenCalled()
    const byName = Object.fromEntries(overview.rows.map((row) => [row.displayName, row.status]))
    expect(byName).toEqual({ 'Env 01': 'healthy', 'Env 02': 'no_data', 'Env 03': 'not_configured' })
  })

  it('makes partial results explicit: loads at most 60 environments, configured ones first', async () => {
    const many = Array.from({ length: 70 }, (_, index) => env(index + 1))
    mocks.environments.mockResolvedValue(many)
    mocks.dataExport.mockResolvedValue({ status: 'ok', packages: [pkg(70)] })
    mocks.probe.mockImplementation(async (candidate: { name: string }) => okProbe(candidate.name, 'org70.crm3.dynamics.com'))

    const overview = await buildOverview(null, '24h')
    expect(overview).toMatchObject({ environmentsTotal: 70, environmentsLoaded: 60 })
    expect(overview.rows).toHaveLength(60)
    expect(overview.rows[0]).toMatchObject({ displayName: 'Env 70', status: 'healthy' })
  })

  it('falls back to observed discovery when Data export cannot be read, and caps the components it probes', async () => {
    mocks.environments.mockResolvedValue([env(1), env(2)])
    mocks.dataExport.mockResolvedValue({ status: 'consent_required', note: 'needs consent' })
    mocks.components.mockResolvedValue({
      components: Array.from({ length: 30 }, (_, index) => ({ resourceId: component(`appi-${index}`), name: `appi-${index}`, resourceGroup: 'rg', subscriptionId: SUB, location: null })),
      truncated: false,
    })
    mocks.probe.mockImplementation(async (candidate: { name: string }) =>
      candidate.name === 'appi-1' ? { ...okProbe('appi-1', 'org1.crm3.dynamics.com') } : { resourceId: component(candidate.name), name: candidate.name, status: 'no_access', rows: [], truncated: false, deniedTables: [] })

    const overview = await buildOverview(null, '7d')
    expect(mocks.probe).toHaveBeenCalledTimes(25)
    expect(overview.discovery).toMatchObject({
      basis: 'observed', dataExport: { status: 'consent_required' },
      observed: { status: 'ok', componentsScanned: 25, componentsTotal: 30, componentsFailed: 24 },
    })
    expect(overview.rows.find((row) => row.displayName === 'Env 01')).toMatchObject({ status: 'healthy', destinations: [{ origin: 'observed', name: 'appi-1' }] })
    const other = overview.rows.find((row) => row.displayName === 'Env 02')!
    expect(other.status).toBe('not_configured')
    expect(other.reason).toContain('could not be checked')
  })

  it('reports every environment as unavailable, not healthy, when observed discovery itself fails', async () => {
    mocks.environments.mockResolvedValue([env(1)])
    mocks.components.mockRejectedValue(new TelemetrySourceError('forbidden', 'Azure Resource Graph did not accept this account.'))
    const overview = await buildOverview(null, '7d')
    expect(overview.rows[0]).toMatchObject({ status: 'unavailable', operations: null, errorRatePct: null, reason: 'Azure Resource Graph did not accept this account.' })
    expect(overview.discovery.observed?.status).toBe('unavailable')
  })

  it('lets consent failures through so the route can report them as consent, not as an empty page', async () => {
    mocks.environments.mockResolvedValue([env(1)])
    const consent = new DelegatedAuthRequiredError('consent_required', 'raw', ['https://api.loganalytics.io/.default'], 'Grant Data.Read')
    mocks.token.mockRejectedValueOnce(consent)
    await expect(buildOverview(null, '7d')).rejects.toBe(consent)

    mocks.components.mockRejectedValueOnce(consent)
    await expect(buildOverview(null, '7d')).rejects.toBe(consent)
  })
})

describe('drilldown', () => {
  const destination = { resourceId: component('appi-prod'), name: 'appi-prod', origin: 'dataExport' as const }
  const failingColumns = ['provider', 'operation', 'operations', 'failed', 'failureRatePct', 'topResultCode', 'firstFailed', 'lastFailed']

  function queryRouter(overrides: Record<string, () => unknown> = {}) {
    mocks.run.mockImplementation(async (_id: string, kql: string) => {
      const section = kql.startsWith('exceptions') ? 'exceptions'
        : kql.includes('opKind') ? 'slow'
          : kql.includes('topResultCode') ? 'failing'
            : kql.includes('by bin = bin(') ? 'timeline' : 'summary'
      if (overrides[section]) return overrides[section]()
      switch (section) {
        case 'summary': return table(['provider', 'operations', 'failed', 'throttled', 'p50Ms', 'p95Ms', 'p99Ms', 'firstSeen', 'lastSeen'], [['dataverse', 100, 5, 2, 10, 200, 400, '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z']])
        case 'timeline': return table(['provider', 'bin', 'operations', 'failed', 'throttled'], [['dataverse', '2026-12-01T00:00:00Z', 100, 5, 2]])
        case 'failing': return table(failingColumns, [['dataverse', 'GET /api/data/v9.0/accounts', 100, 5, 5, '412', null, null]])
        case 'exceptions': return table(['problem', 'exceptionType', 'source', 'entityName', 'count_', 'firstSeen', 'lastSeen', 'sampleMessage'], [['CrmException', 'CrmException', 'System', 'account', 3, null, null, 'Failed for jane@contoso.com on 11111111-2222-4333-8444-555555555555']])
        default: return table(['opKind', 'name', 'calls', 'failed', 'p50Ms', 'p95Ms', 'p99Ms', 'maxMs'], [['api', 'GET /api/data/v9.0/accounts', 100, 5, 10, 200, 400, 900]])
      }
    })
  }

  beforeEach(() => {
    mocks.environments.mockResolvedValue([env(1), env(2, { organizationId: null, instanceHost: null })])
    mocks.readCached.mockResolvedValue({ rows: [{ environmentId: guid(1), destinations: [destination] }] })
  })

  it('rejects unknown environments, non-component resource IDs, and environments with no destination to read', async () => {
    await expect(buildDrilldown(null, { environmentId: guid(9), range: '7d', resourceId: destination.resourceId })).rejects.toMatchObject({ status: 404 })
    await expect(buildDrilldown(null, { environmentId: guid(1), range: '7d', resourceId: '/subscriptions/x/providers/Microsoft.Storage/storageAccounts/a' })).rejects.toBeInstanceOf(TelemetryRequestError)
    mocks.environments.mockResolvedValue([env(1)])
    mocks.dataExport.mockResolvedValue({ status: 'ok', packages: [] })
    await expect(buildDrilldown(null, { environmentId: guid(1), range: '7d' })).rejects.toMatchObject({ status: 409 })
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('returns aggregated sections with sanitized messages and keeps a discovered destination label', async () => {
    queryRouter()
    const payload = await buildDrilldown(null, { environmentId: guid(1), range: '7d', resourceId: destination.resourceId })
    expect(payload.destination).toEqual(destination)
    expect(payload.summary.rows[0]).toMatchObject({ provider: 'dataverse', operations: 100, errorRatePct: 5, throttled: 2 })
    expect(payload.exceptions.rows[0].sampleMessage).toBe('Failed for [email] on [id]')
    expect(JSON.stringify(payload)).not.toContain('jane@contoso.com')
  })

  it('labels an explicit pick as chosen and never persists it', async () => {
    queryRouter()
    mocks.readCached.mockResolvedValue(undefined)
    const payload = await buildDrilldown(null, { environmentId: guid(1), range: '30d', resourceId: component('appi-other') })
    expect(payload.destination).toEqual({ resourceId: component('appi-other'), name: 'appi-other', origin: 'chosen' })
  })

  it('reports a capped result set instead of presenting it as complete', async () => {
    const rows = Array.from({ length: 101 }, (_, index) => ['dataverse', `GET /op${index}`, 10, 1, 10, '500', null, null])
    queryRouter({ failing: () => table(failingColumns, rows) })
    const payload = await buildDrilldown(null, { environmentId: guid(1), range: '7d', resourceId: destination.resourceId })
    expect(payload.failingOperations).toMatchObject({ status: 'ok', truncated: true })
    expect(payload.failingOperations.rows).toHaveLength(100)
  })

  it('skips exceptions for an environment without Dataverse and says why', async () => {
    queryRouter()
    const payload = await buildDrilldown(null, { environmentId: guid(2), range: '7d', resourceId: destination.resourceId })
    expect(payload.exceptions).toMatchObject({ status: 'skipped', rows: [], note: 'This environment has no Dataverse database.' })
    expect(mocks.run.mock.calls.some(([, kql]) => String(kql).startsWith('exceptions'))).toBe(false)
  })

  it('surfaces access and consent gaps as errors, never as an empty chart', async () => {
    queryRouter({ failing: () => { throw new AppInsightsAccessError(destination.resourceId) } })
    await expect(buildDrilldown(null, { environmentId: guid(1), range: '7d', resourceId: destination.resourceId })).rejects.toBeInstanceOf(AppInsightsAccessError)

    const consent = new DelegatedAuthRequiredError('consent_required', 'raw')
    queryRouter({ summary: () => { throw consent } })
    await expect(buildDrilldown(null, { environmentId: guid(1), range: '7d', resourceId: destination.resourceId })).rejects.toBe(consent)
  })

  it('degrades individual sections on ordinary failures and fails only when every section failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    queryRouter({ slow: () => { throw new Error('boom') } })
    const partial = await buildDrilldown(null, { environmentId: guid(1), range: '7d', resourceId: destination.resourceId })
    expect(partial.slowOperations).toMatchObject({ status: 'unavailable', rows: [], note: 'This section could not be loaded.' })
    expect(partial.summary.status).toBe('ok')

    mocks.run.mockRejectedValue(new Error('down'))
    await expect(buildDrilldown(null, { environmentId: guid(1), range: '7d', resourceId: destination.resourceId })).rejects.toBeInstanceOf(TelemetrySourceError)
  })

  it('reports tables Azure Monitor withheld', async () => {
    queryRouter({ summary: () => ({ ...table(['provider', 'operations', 'failed', 'throttled', 'p50Ms', 'p95Ms', 'p99Ms', 'firstSeen', 'lastSeen'], []), partialAccess: { deniedTables: ['exceptions'] } }) })
    const payload = await buildDrilldown(null, { environmentId: guid(1), range: '7d', resourceId: destination.resourceId })
    expect(payload.partialAccess).toEqual({ deniedTables: ['exceptions'] })
  })
})
