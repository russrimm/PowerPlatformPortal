import { describe, expect, it } from 'vitest'

import {
  assembleOverviewRows,
  matchHealthRows,
  parseDataExportConnections,
  parseHealthRows,
  toEnvironmentRef,
  type ComponentProbe,
  type DataExportPackage,
  type EnvironmentRef,
  type HealthRow,
} from '@/lib/power-platform/environment-telemetry/discovery'

const SUB = '11111111-2222-4333-8444-555555555555'
const component = (name: string) =>
  `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/microsoft.insights/components/${name}`
const ENV_A: EnvironmentRef = {
  environmentId: 'aaaaaaaa-0000-4000-8000-000000000001', displayName: 'Production', sku: 'Production', isManaged: true,
  organizationId: 'bbbbbbbb-0000-4000-8000-000000000001', instanceHost: 'prod.crm3.dynamics.com',
}
const ENV_B: EnvironmentRef = {
  environmentId: 'aaaaaaaa-0000-4000-8000-000000000002', displayName: 'Sandbox', sku: 'Sandbox', isManaged: false,
  organizationId: null, instanceHost: null,
}
const SECRET_KEY = 'cccccccc-0000-4000-8000-00000000dead'

const exportPackage = (overrides: Partial<DataExportPackage> = {}): DataExportPackage => ({
  id: 'pkg-1', provider: 'dataverse', label: 'Dataverse to App Insights',
  environments: [{ environmentId: ENV_A.environmentId, organizationId: ENV_A.organizationId }],
  sink: { resourceId: component('appi-prod'), name: 'appi-prod', instrumentationKey: SECRET_KEY },
  scenarios: [{ name: 'Inbound API Requests', state: 'Connected', lastRunOn: '11/19/2026 11:58:27' }],
  ...overrides,
})

const dataverseRows = (overrides: Partial<HealthRow> = {}): HealthRow[] => [
  { provider: 'dataverse', keyKind: 'host', envKey: 'prod.crm3.dynamics.com', operations: 1000, failed: 10, p95Ms: 240, lastSeen: '2026-12-02T10:00:00Z', ...overrides },
]
const probe = (overrides: Partial<ComponentProbe> = {}): ComponentProbe => ({
  resourceId: component('appi-prod'), name: 'appi-prod', status: 'ok', rows: dataverseRows(), truncated: false, deniedTables: [], ...overrides,
})

function assemble(options: {
  packages?: DataExportPackage[] | null
  probes?: ComponentProbe[]
  environments?: EnvironmentRef[]
  sinkIds?: Map<string, string | null>
  unprobed?: number
}) {
  const probes = options.probes ?? [probe()]
  return assembleOverviewRows({
    environments: options.environments ?? [ENV_A, ENV_B],
    packages: options.packages === undefined ? [exportPackage()] : options.packages,
    sinkIds: options.sinkIds ?? new Map([['pkg-1', component('appi-prod')]]),
    probes: new Map(probes.map((entry) => [entry.resourceId.toLowerCase(), entry])),
    windowLabel: 'in the last 7 days',
    unprobedComponents: options.unprobed ?? 0,
    observedNote: '',
  })
}

describe('Data export discovery', () => {
  it('reads packages defensively and keeps only Application Insights sinks', () => {
    const packages = parseDataExportConnections({
      value: [
        {
          id: 'one', source: 'AppInsight', resourceProvider: 'cloud flow', packageName: 'Flows',
          environments: [{ environmentId: ENV_A.environmentId, organizationId: ENV_A.organizationId }],
          sink: { type: 'AppInsights', id: component('appi-prod'), resourceName: 'appi-prod', key: SECRET_KEY, connectionString: 'InstrumentationKey=secret' },
          status: [{ name: 'cloud flow runs', state: 'Connected', lastRunOn: '11/19/2026 11:57:11' }],
        },
        { id: 'blob', source: 'Blob', resourceProvider: 'dataverse', sink: { type: 'BlobStorage', resourceName: 'x' } },
        'garbage', null,
      ],
    })
    expect(packages).toHaveLength(1)
    expect(packages[0]).toMatchObject({ provider: 'cloudFlow', sink: { resourceId: component('appi-prod'), instrumentationKey: SECRET_KEY } })
    expect(parseDataExportConnections({ value: 'nope' })).toEqual([])
    expect(parseDataExportConnections(undefined)).toEqual([])
  })

  it('maps BAP environment payloads and tolerates missing Dataverse metadata', () => {
    expect(toEnvironmentRef({
      name: ENV_A.environmentId,
      properties: {
        displayName: 'Production', environmentSku: 'Production', governanceConfiguration: { protectionLevel: 'Standard' },
        linkedEnvironmentMetadata: { resourceId: ENV_A.organizationId, instanceUrl: 'https://prod.crm3.dynamics.com/' },
      },
    })).toMatchObject({ isManaged: true, organizationId: ENV_A.organizationId, instanceHost: 'prod.crm3.dynamics.com' })
    expect(toEnvironmentRef({ name: 'x', properties: { displayName: 'No Dataverse' } })).toMatchObject({ organizationId: null, instanceHost: null, isManaged: null })
    expect(toEnvironmentRef({ properties: {} })).toBeNull()
  })

  it('maps probe rows to environments by host, organization, or environment ID, including Default- IDs', () => {
    const rows: HealthRow[] = [
      ...dataverseRows(),
      { provider: 'dataverse', keyKind: 'organizationId', envKey: ENV_A.organizationId!, operations: 0, failed: 0, p95Ms: null, lastSeen: null },
      { provider: 'cloudFlow', keyKind: 'environmentId', envKey: ENV_B.environmentId, operations: 5, failed: 0, p95Ms: null, lastSeen: null },
    ]
    expect(matchHealthRows(rows, ENV_A)).toHaveLength(2)
    expect(matchHealthRows(rows, ENV_B)).toHaveLength(1)
    const defaultEnv = { ...ENV_B, environmentId: `Default-${ENV_B.environmentId}` }
    expect(matchHealthRows(rows, defaultEnv)).toHaveLength(1)
    expect(parseHealthRows([{ provider: 'nope', keyKind: 'host', envKey: 'x' }, { provider: 'dataverse', keyKind: 'host', envKey: 'H', operations: '7', failed: 1 }]))
      .toEqual([expect.objectContaining({ envKey: 'h', operations: 7, failed: 1, p95Ms: null })])
  })
})

describe('environment classification', () => {
  it('classifies configured, not configured, and healthy environments from Data export packages', () => {
    const [prod, sandbox] = assemble({})
    expect(prod).toMatchObject({ status: 'healthy', errorRatePct: 1, operations: 1000, failed: 10, p95Ms: 240, providers: ['dataverse'] })
    expect(prod.destinations).toEqual([{ resourceId: component('appi-prod'), name: 'appi-prod', origin: 'dataExport' }])
    expect(sandbox).toMatchObject({ status: 'not_configured', destinations: [], operations: null, errorRatePct: null, p95Ms: null })
    expect(sandbox.reason).toContain('No Data export package')
  })

  it('marks failure rates at or above the threshold degraded only with enough volume', () => {
    expect(assemble({ probes: [probe({ rows: dataverseRows({ operations: 100, failed: 10 }) })] })[0]).toMatchObject({ status: 'degraded', errorRatePct: 10 })
    expect(assemble({ probes: [probe({ rows: dataverseRows({ operations: 10, failed: 5 }) })] })[0].status).toBe('healthy')
  })

  it('degrades when an export scenario is not connected even with clean telemetry', () => {
    const packages = [exportPackage({ scenarios: [{ name: 'Plugin executions', state: 'Failed', lastRunOn: null }] })]
    expect(assemble({ packages })[0]).toMatchObject({ status: 'degraded', reason: expect.stringContaining('Plugin executions') })
  })

  it('reports no telemetry instead of zero or healthy when the destination returns nothing for the environment', () => {
    const row = assemble({ probes: [probe({ rows: [] })] })[0]
    expect(row).toMatchObject({ status: 'no_data', operations: null, failed: null, errorRatePct: null, p95Ms: null, lastSeen: null })
    const presenceOnly = assemble({ probes: [probe({ rows: [{ provider: 'dataverse', keyKind: 'organizationId', envKey: ENV_A.organizationId!, operations: 0, failed: 0, p95Ms: null, lastSeen: '2026-12-02T10:00:00Z' }] })] })[0]
    expect(presenceOnly).toMatchObject({ status: 'no_data', operations: null, errorRatePct: null })
  })

  it('reports no access when the destination cannot be read, and unavailable when it cannot be queried', () => {
    expect(assemble({ probes: [probe({ status: 'no_access', rows: [] })] })[0]).toMatchObject({ status: 'no_access' })
    expect(assemble({ probes: [probe({ status: 'unavailable', rows: [] })] })[0]).toMatchObject({ status: 'unavailable' })
    expect(assemble({ probes: [], sinkIds: new Map([['pkg-1', null]]) })[0]).toMatchObject({ status: 'no_access', destinations: [] })
  })

  it('surfaces withheld tables, capped results, and unreadable extra destinations as notes on the figures', () => {
    const second = exportPackage({ id: 'pkg-2', sink: { resourceId: component('appi-second'), name: 'appi-second', instrumentationKey: null } })
    const row = assemble({
      packages: [exportPackage(), second],
      sinkIds: new Map([['pkg-1', component('appi-prod')], ['pkg-2', component('appi-second')]]),
      probes: [probe({ deniedTables: ['exceptions'], truncated: true }), probe({ resourceId: component('appi-second'), name: 'appi-second', status: 'no_access', rows: [] })],
    })[0]
    expect(row.status).toBe('healthy')
    expect(row.reason).toContain('1 destination could not be read')
    expect(row.reason).toContain('withheld exceptions')
    expect(row.reason).toContain('capped')
  })

  it('treats observed discovery as "not detected", never proof of "not configured"', () => {
    const [prod, sandbox] = assemble({ packages: null, unprobed: 2 })
    expect(prod).toMatchObject({ status: 'healthy', destinations: [{ origin: 'observed', name: 'appi-prod' }], exports: [] })
    expect(sandbox.status).toBe('not_configured')
    expect(sandbox.reason).toContain('may export to a resource you cannot read')
    expect(sandbox.reason).toContain('2 could not be checked')
  })

  it('never returns an instrumentation key or connection string to the browser', () => {
    const serialized = JSON.stringify([assemble({}), assemble({ packages: null })])
    expect(serialized).not.toContain(SECRET_KEY)
    expect(serialized.toLowerCase()).not.toContain('connectionstring')
  })
})
