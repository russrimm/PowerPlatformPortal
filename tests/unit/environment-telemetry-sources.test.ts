import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  adminToken: vi.fn(), armToken: vi.fn(), bapToken: vi.fn(), logToken: vi.fn(), platformToken: vi.fn(),
  tenant: vi.fn(), fetchJson: vi.fn(), query: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/graphClient', () => ({
  getAdminCenterTokenForUser: mocks.adminToken, getAzureTokenForUser: mocks.armToken, getBapTokenForUser: mocks.bapToken,
  getLogAnalyticsTokenForUser: mocks.logToken, getPowerPlatformTokenForUser: mocks.platformToken,
}))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.tenant }))
vi.mock('@/lib/power-platform/drift/collectors/shared', () => ({ fetchJson: mocks.fetchJson }))
vi.mock('@/lib/appInsightsQuery', () => ({
  AppInsightsAccessError: class AppInsightsAccessError extends Error { readonly status = 403 },
  queryAppInsightsByResourceId: mocks.query,
  toRowObjects: (result: { tables: { columns: { name: string }[]; rows: unknown[][] }[] }) =>
    (result.tables[0]?.rows ?? []).map((row) => Object.fromEntries(result.tables[0].columns.map((column, index) => [column.name, row[index]]))),
}))

import { AppInsightsAccessError } from '@/lib/appInsightsQuery'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  fetchDataExportPackages, listComponents, listEnvironments, probeComponent, resolveComponentsByKeys, TelemetrySourceError,
} from '@/lib/power-platform/environment-telemetry/sources.server'

const SUB = '11111111-2222-4333-8444-555555555555'
const component = (name: string) => `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/microsoft.insights/components/${name}`
const TENANT = '11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset())
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mocks.tenant.mockResolvedValue(TENANT)
  for (const token of [mocks.adminToken, mocks.armToken, mocks.bapToken, mocks.logToken, mocks.platformToken]) token.mockResolvedValue('test-token')
})

describe('Data export lookup', () => {
  const connections = { value: [{ id: 'p', source: 'AppInsight', resourceProvider: 'dataverse', environments: [{ environmentId: 'e' }], sink: { type: 'AppInsights', id: component('appi-a'), resourceName: 'appi-a' }, status: [] }] }

  it('reads the regional connections endpoint with the admin analytics audience, never an app-only token', async () => {
    mocks.fetchJson
      .mockResolvedValueOnce({ ok: true, data: { geoName: 'us' } })
      .mockResolvedValueOnce({ ok: true, data: connections })
    const result = await fetchDataExportPackages()
    expect(result.status).toBe('ok')
    expect(mocks.adminToken).toHaveBeenCalledWith('adminAnalyticsDefault')
    const urls = mocks.fetchJson.mock.calls.map(([url]) => String(url))
    expect(urls[0]).toBe('https://111111111111411181111111111111.11.tenant.api.powerplatform.com/gateway/cluster?api-version=1')
    expect(urls[1]).toBe('https://na.csanalytics.powerplatform.microsoft.com/api/v2/connections')
  })

  it('says consent is missing for the admin analytics service instead of failing the page', async () => {
    mocks.fetchJson.mockResolvedValueOnce({ ok: true, data: { geoName: 'us' } })
    mocks.adminToken.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001'))
    const result = await fetchDataExportPackages()
    expect(result).toMatchObject({ status: 'consent_required' })
    expect(JSON.stringify(result)).not.toContain('AADSTS')
    expect(mocks.fetchJson).toHaveBeenCalledTimes(1)
  })

  it('degrades to unavailable for other token failures, unknown regions, and rejected requests', async () => {
    mocks.fetchJson.mockResolvedValue({ ok: true, data: { geoName: 'us' } })
    mocks.adminToken.mockRejectedValueOnce(new DelegatedAuthRequiredError('obo_failed', 'x'))
    expect((await fetchDataExportPackages()).status).toBe('unavailable')

    mocks.fetchJson.mockReset()
    mocks.fetchJson.mockResolvedValueOnce({ ok: true, data: { geoName: 'mars' } })
    expect((await fetchDataExportPackages()).status).toBe('unavailable')

    mocks.fetchJson.mockReset()
    mocks.fetchJson.mockResolvedValueOnce({ ok: true, data: { geoName: 'us' } }).mockResolvedValueOnce({ ok: false, status: 403 })
    expect(await fetchDataExportPackages()).toMatchObject({ status: 'unavailable', note: expect.stringContaining('did not accept this account') })
  })
})

describe('Azure Monitor probes and Resource Graph', () => {
  const probeInput = { resourceId: component('appi-a'), name: 'appi-a' }
  const rows = (...entries: unknown[][]) => ({ tables: [{ columns: ['provider', 'keyKind', 'envKey', 'operations', 'failed', 'p95Ms', 'lastSeen'].map((name) => ({ name })), rows: entries }] })

  it('parses probe rows and carries withheld tables', async () => {
    mocks.query.mockResolvedValue({ ...rows(['dataverse', 'host', 'ORG.crm3.dynamics.com', 10, 1, 120, '2026-12-02T00:00:00Z']), partialAccess: { deniedTables: ['exceptions'] } })
    const probe = await probeComponent(probeInput, '7d')
    expect(probe).toMatchObject({ status: 'ok', deniedTables: ['exceptions'], rows: [{ envKey: 'org.crm3.dynamics.com', operations: 10 }] })
    expect(mocks.query.mock.calls[0][2]).toBe('P7D')
    expect(mocks.query.mock.calls[0][3].signal).toBeInstanceOf(AbortSignal)
  })

  it('turns access gaps and outages into statuses but lets consent failures through with a vetted detail', async () => {
    mocks.query.mockRejectedValueOnce(new AppInsightsAccessError('denied'))
    expect((await probeComponent(probeInput, '7d')).status).toBe('no_access')
    mocks.query.mockRejectedValueOnce(new Error('timeout'))
    expect((await probeComponent(probeInput, '7d')).status).toBe('unavailable')

    mocks.query.mockRejectedValueOnce(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001', ['https://api.loganalytics.io/.default']))
    const error = await probeComponent(probeInput, '7d').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(DelegatedAuthRequiredError)
    expect((error as DelegatedAuthRequiredError).clientDetail).toContain('Data.Read')
    expect((error as DelegatedAuthRequiredError).clientDetail!.length).toBeLessThan(300)
  })

  it('lists components through Resource Graph with the caller token and reports a capped list', async () => {
    mocks.fetchJson.mockResolvedValue({ ok: true, data: { data: [
      { id: component('appi-a'), name: 'appi-a', resourceGroup: 'rg-demo', subscriptionId: SUB, location: 'eastus' },
      { id: component('appi-b'), name: 'appi-b', resourceGroup: 'rg-demo', subscriptionId: SUB, location: null },
      { id: '/subscriptions/x/providers/Microsoft.Storage/storageAccounts/skip', name: 'skip' },
    ] } })
    const result = await listComponents(2)
    expect(result.components.map((entry) => entry.name)).toEqual(['appi-a', 'appi-b'])
    expect(result.truncated).toBe(true)
    expect(String(mocks.fetchJson.mock.calls[0][1].headers.Authorization)).toBe('Bearer test-token')
    expect(JSON.parse(mocks.fetchJson.mock.calls[0][1].body).subscriptions).toEqual([])
  })

  it('maps Resource Graph and environment list failures to client-safe source errors and consent hints', async () => {
    mocks.fetchJson.mockResolvedValueOnce({ ok: false, status: 403 })
    await expect(listComponents(5)).rejects.toMatchObject({ kind: 'forbidden' })
    mocks.fetchJson.mockResolvedValueOnce({ ok: false, status: 500 })
    await expect(listComponents(5)).rejects.toBeInstanceOf(TelemetrySourceError)

    mocks.bapToken.mockRejectedValueOnce(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001'))
    const error = await listEnvironments().catch((caught: unknown) => caught)
    expect((error as DelegatedAuthRequiredError).clientDetail).toContain('PowerApps Service')
  })

  it('matches agent connection identifiers in one Resource Graph call, using only GUIDs', async () => {
    const ikey = '11111111-aaaa-4bbb-8ccc-000000000001'
    const appId = '22222222-aaaa-4bbb-8ccc-000000000001'
    mocks.fetchJson.mockResolvedValue({ ok: true, data: { data: [
      { id: component('appi-a'), name: 'appi-a', ikey: ikey.toUpperCase(), appId },
      { id: '/subscriptions/x/providers/Microsoft.Storage/storageAccounts/skip', name: 'skip', ikey, appId },
    ] } })

    const matches = await resolveComponentsByKeys({
      instrumentationKeys: [ikey.toUpperCase(), ikey, "x') | take 1 //", ''],
      applicationIds: [appId, 'not-a-guid'],
    })
    expect(matches).toEqual([{ resourceId: component('appi-a'), name: 'appi-a', instrumentationKey: ikey, applicationId: appId }])

    expect(mocks.fetchJson).toHaveBeenCalledTimes(1)
    const request = mocks.fetchJson.mock.calls[0][1]
    expect(String(request.headers.Authorization)).toBe('Bearer test-token')
    const query = String(JSON.parse(request.body).query)
    expect(query).toContain(`tostring(properties.InstrumentationKey) in~ ('${ikey}')`)
    expect(query).toContain(`tostring(properties.AppId) in~ ('${appId}')`)
    expect(query).not.toContain('take 1 //')
    expect(query).not.toContain('not-a-guid')
  })

  it('does not call Resource Graph when no identifier is usable, and reports its failures as source errors', async () => {
    expect(await resolveComponentsByKeys({ instrumentationKeys: ['nope'], applicationIds: [] })).toEqual([])
    expect(mocks.fetchJson).not.toHaveBeenCalled()

    mocks.fetchJson.mockResolvedValueOnce({ ok: false, status: 403 })
    await expect(resolveComponentsByKeys({ instrumentationKeys: ['11111111-aaaa-4bbb-8ccc-000000000001'], applicationIds: [] }))
      .rejects.toMatchObject({ kind: 'forbidden' })
  })
})
