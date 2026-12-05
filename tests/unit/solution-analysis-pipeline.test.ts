/**
 * End-to-end pipeline test against a Dataverse FIXTURE at the HTTP boundary.
 * Every response below is synthetic (Fabrikam, 00000000-style IDs). The test
 * records every request to prove the analysis is read-only apart from the
 * documented export calls, stays on the organization origin, refuses redirects,
 * and never asks for a secret environment variable value.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMsapp, buildSolution } from '../support/solutionFixtures'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/graphFetch', () => ({ sleep: async () => undefined }))
vi.mock('@/lib/graphClient', () => ({ getAzureAiToken: vi.fn(), getCognitiveServicesTokenForUser: vi.fn() }))

const mocks = vi.hoisted(() => ({ resolve: vi.fn() }))
vi.mock('@/lib/tenants/solutions', () => ({ resolveTenantSolutionEnvironment: mocks.resolve }))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { runSolutionAnalysis, type AnalysisStage } from '@/lib/power-platform/solution-analysis/pipeline.server'

const ORIGIN = 'https://fabrikam.crm.dynamics.com'
const TOKEN = 'fixture-dataverse-token'
const SOLUTION = '33333333-3333-4333-8333-333333333333'
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const SECRET_VALUE = 'FabrikamKeyVaultSecretReference-0f1e2d3c4b5a6978'
const SECRET_DEF = ID(901)
const PLAIN_DEF = ID(902)

interface Recorded { method: string; url: string; redirect?: string; authorization?: string; body?: string }
const calls: Recorded[] = []

interface Behavior {
  managed?: boolean
  exportStatus?: number
  downloadBody?: string
  failSet?: string
  exportPackage?: Buffer
}
let behavior: Behavior = {}

const solutionRow = () => ({
  solutionid: SOLUTION, uniquename: 'FabrikamInspections', friendlyname: 'Fabrikam Inspections', version: '1.4.0.0',
  ismanaged: behavior.managed === true, installedon: '2026-01-10T00:00:00Z', modifiedon: '2026-02-20T00:00:00Z', createdon: '2026-01-01T00:00:00Z',
  publisherid: { friendlyname: 'Fabrikam Labs', uniquename: 'fabrikam', customizationprefix: 'fab' },
})

function respond(url: URL, init: RequestInit): Response {
  const path = decodeURIComponent(url.pathname.replace('/api/data/v9.2/', ''))
  const query = decodeURIComponent(url.search)
  const json = (value: unknown) => Response.json(value)
  if (init.method === 'POST') {
    if (path === 'ExportSolutionAsync') {
      return behavior.exportStatus ? new Response('{}', { status: behavior.exportStatus }) : json({ AsyncOperationId: ID(11), ExportJobId: ID(12) })
    }
    if (path === 'DownloadSolutionExportData') {
      if (behavior.downloadBody !== undefined) return json({ ExportSolutionFile: behavior.downloadBody })
      const zip = behavior.exportPackage ?? buildSolution({
        apps: { fab_inspections_a1b2c: buildMsapp({ dataSources: ['Inspections'], screens: [{ name: 'Screen1', children: [{ name: 'Label1', rules: { Text: 'LookUp(Settings, Name = "fab_ApiUrl").Value' } }] }] }) },
        environmentVariables: [{ schemaName: 'fab_ApiUrl', displayName: 'API URL', defaultValue: 'https://api.fabrikam.example/v1' }],
      })
      return json({ ExportSolutionFile: zip.toString('base64') })
    }
    return new Response('{}', { status: 404 })
  }
  if (behavior.failSet && path === behavior.failSet) return new Response('{"error":{"message":"raw upstream failure text"}}', { status: 403 })
  if (path === `solutions(${SOLUTION})`) return json(solutionRow())
  if (path === 'solutions') {
    if (query.includes('_parentsolutionid_value')) return json({ value: [{ solutionid: ID(21) }, { solutionid: ID(22) }] })
    return json({ value: [] })
  }
  if (path.startsWith('RetrieveMissingDependencies')) {
    return json({ value: [{ requiredcomponenttype: 1, requiredcomponentobjectid: ID(31), dependentcomponenttype: 29, dependentcomponentobjectid: ID(32) }] })
  }
  if (path === 'solutioncomponents') {
    return json({ value: [
      { objectid: ID(41), componenttype: 300 }, { objectid: ID(42), componenttype: 80 }, { objectid: ID(43), componenttype: 29 },
      { objectid: ID(44), componenttype: 61 }, { objectid: SECRET_DEF, componenttype: 380 }, { objectid: PLAIN_DEF, componenttype: 380 },
      { objectid: ID(45), componenttype: 371 }, { objectid: ID(46), componenttype: 10112 }, { objectid: ID(47), componenttype: 1 },
    ] })
  }
  if (path === 'canvasapps') {
    return json({ value: [{ canvasappid: ID(41), name: 'fab_inspections_a1b2c', displayname: 'Inspections', status: 'Ready', appversion: '2026-02-01T08:00:00Z', createdbyclientversion: '3.25011.7', minclientversion: '3.24101.2', lastpublishtime: '2026-02-01T10:00:00Z', lastmodifiedtime: '2026-02-10T10:00:00Z', ismanaged: false }] })
  }
  if (path === 'appmodules') return json({ value: [{ appmoduleid: ID(42), name: 'Inspector hub', uniquename: 'fab_hub', publishedon: '2026-01-01T00:00:00Z', modifiedon: '2026-01-05T00:00:00Z', ismanaged: false }] })
  if (path === 'workflows') return json({ value: [{ workflowid: ID(43), name: 'Sync inspections', category: 5, statecode: 0, modifiedon: '2026-01-02T00:00:00Z' }] })
  if (path === 'bots') return json({ value: [{ botid: ID(46), name: 'Helper agent', publishedon: '2026-01-01T00:00:00Z', modifiedon: '2026-01-02T00:00:00Z' }] })
  if (path === 'webresourceset') return json({ value: [{ webresourceid: ID(44), name: 'fab_/app.js', modifiedon: '2026-01-02T00:00:00Z' }] })
  if (path === 'connectionreferences') return json({ value: [{ connectionreferenceid: ID(45), connectionreferencelogicalname: 'fab_dv', connectionreferencedisplayname: 'Dataverse', connectorid: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps', statecode: 0 }] })
  if (path === 'environmentvariabledefinitions') {
    if (query.includes('defaultvalue')) return json({ value: [{ environmentvariabledefinitionid: PLAIN_DEF, defaultvalue: 'https://api.fabrikam.example/v1' }] })
    return json({ value: [
      { environmentvariabledefinitionid: SECRET_DEF, schemaname: 'fab_Vault', displayname: 'Vault', type: 100000005 },
      { environmentvariabledefinitionid: PLAIN_DEF, schemaname: 'fab_ApiUrl', displayname: 'API URL', type: 100000000 },
    ] })
  }
  if (path === 'environmentvariablevalues') {
    const asksForValue = /\$select=[^&]*,value/.test(query)
    const rows: Record<string, unknown>[] = []
    if (query.includes(PLAIN_DEF)) rows.push({ environmentvariablevalueid: ID(51), _environmentvariabledefinitionid_value: PLAIN_DEF, ...(asksForValue ? { value: 'https://api.test.fabrikam.example/v1' } : {}) })
    // A mis-built reader that asked for a secret's value would receive it here, and the test would see it leak.
    if (query.includes(SECRET_DEF)) rows.push({ environmentvariablevalueid: ID(52), _environmentvariabledefinitionid_value: SECRET_DEF, ...(asksForValue ? { value: SECRET_VALUE } : {}) })
    return json({ value: rows })
  }
  if (path.startsWith('asyncoperations')) return json({ statecode: 3, statuscode: 30 })
  return new Response('{}', { status: 404 })
}

beforeEach(() => {
  calls.length = 0
  behavior = {}
  vi.clearAllMocks()
  mocks.resolve.mockResolvedValue({ origin: ORIGIN, token: TOKEN })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const headers = init.headers as Record<string, string> | undefined
    calls.push({ method: init.method ?? 'GET', url: url.href, redirect: init.redirect, authorization: headers?.Authorization, body: typeof init.body === 'string' ? init.body : undefined })
    return respond(url, init)
  }))
})

function run(overrides: Partial<Parameters<typeof runSolutionAnalysis>[0]> = {}) {
  const stages: AnalysisStage[] = []
  const controller = new AbortController()
  const promise = runSolutionAnalysis({
    tenantId: '11111111-1111-4111-8111-111111111111', environmentId: '22222222-2222-4222-8222-222222222222', solutionId: SOLUTION,
    includePackage: true, signal: controller.signal, deadline: Date.now() + 60_000, onStage: (stage) => stages.push(stage), ...overrides,
  })
  return { promise, stages, controller }
}

describe('solution analysis pipeline (Dataverse fixture)', () => {
  it('reads metadata, exports the unmanaged solution and analyzes it, read-only and on the organization origin', async () => {
    const { promise, stages } = run()
    const result = await promise
    const analysis = result.metadata
    expect(stages).toEqual(['connect', 'metadata', 'export', 'analyze', 'done'])
    expect(analysis.source).toBe('dataverse-export')
    expect(analysis.live!.solution).toMatchObject({ uniqueName: 'FabrikamInspections', version: '1.4.0.0', publisher: 'Fabrikam Labs', patchCount: 2, hasStagedUpgrade: false, installedOn: '2026-01-10T00:00:00Z' })
    expect(analysis.live!.componentCounts).toEqual(expect.arrayContaining([{ label: 'Table', count: 1 }]))
    expect(analysis.live!.dependencies).toHaveLength(1)

    // Request audit: only documented export POSTs, same origin, no redirects, delegated token only.
    const posts = calls.filter((call) => call.method === 'POST')
    expect(posts.map((call) => new URL(call.url).pathname.split('/').pop())).toEqual(['ExportSolutionAsync', 'DownloadSolutionExportData'])
    expect(JSON.parse(posts[0].body!)).toEqual({ SolutionName: 'FabrikamInspections', Managed: false })
    for (const call of calls) {
      expect(new URL(call.url).origin).toBe(ORIGIN)
      expect(call.redirect).toBe('error')
      expect(call.authorization).toBe(`Bearer ${TOKEN}`)
      expect(['GET', 'POST']).toContain(call.method)
    }
    expect(calls.some((call) => /PATCH|DELETE|PUT/.test(call.method))).toBe(false)
    expect(calls.some((call) => /PublishXml|PublishAll|ImportSolution|Delete/i.test(call.url))).toBe(false)

    // Facts that only Dataverse can supply.
    const app = analysis.canvasApps[0]
    expect(app.engine).toMatchObject({ createdByClientVersion: '3.25011.7', minClientVersion: '3.24101.2' })
    expect(app.publish).toMatchObject({ lastPublished: '2026-02-01T10:00:00Z', modifiedAfterPublish: true })
    const rules = analysis.findings.map((finding) => finding.ruleId)
    expect(rules).toEqual(expect.arrayContaining(['PUB-001', 'PUB-002', 'PUB-003', 'FLW-STATE-001', 'ALM-001', 'ALM-002', 'ALM-003', 'CONN-001']))
    const variables = Object.fromEntries(analysis.inventory.environmentVariables.map((variable) => [variable.schemaName, variable]))
    expect(variables.fab_ApiUrl).toMatchObject({ hasCurrentValue: true, currentValue: 'https://api.test.fabrikam.example/v1', currentDiffersFromDefault: true })
    expect(variables.fab_Vault).toMatchObject({ isSecret: true, hasCurrentValue: true })
    expect(variables.fab_Vault.currentValue).toBeUndefined()
    expect(variables.fab_Vault.defaultValue).toBeUndefined()
    expect(analysis.connectionReferences[0]).toMatchObject({ logicalName: 'fab_dv', hasConnection: false })
  })

  it('never requests a secret variable value, default or content', async () => {
    const { promise } = run()
    const result = await promise
    expect(JSON.stringify(result)).not.toContain(SECRET_VALUE)
    const reads = calls.map((call) => decodeURIComponent(call.url))
    expect(reads.filter((url) => url.includes('defaultvalue')).every((url) => !url.includes(SECRET_DEF))).toBe(true)
    expect(reads.filter((url) => /environmentvariablevalues.*\$select=[^&]*,value/.test(url)).every((url) => !url.includes(SECRET_DEF))).toBe(true)
    expect(reads.some((url) => /webresourceset.*\$select=[^&]*content/.test(url))).toBe(false)
  })

  it('skips the export for an installed managed solution and says why', async () => {
    behavior.managed = true
    const { promise } = run()
    const result = await promise
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
    expect(result.metadata.source).toBe('dataverse-metadata')
    expect(result.metadata.coverage.find((entry) => entry.area === 'Solution package')).toMatchObject({ status: 'skipped', detail: expect.stringContaining('managed') })
    expect(result.metadata.canvasApps).toEqual([])
  })

  it('does not export when package analysis is turned off', async () => {
    const { promise } = run({ includePackage: false })
    const result = await promise
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
    expect(result.metadata.coverage.find((entry) => entry.area === 'Solution package')!.detail).toContain('turned off')
  })

  it('degrades to a labeled metadata-only report when the export is refused, and re-authenticates on 401', async () => {
    behavior.exportStatus = 403
    const refused = await run().promise
    expect(refused.metadata.source).toBe('dataverse-metadata')
    expect(refused.metadata.coverage.find((entry) => entry.area === 'Solution package')!.detail).toContain('not allowed to export')

    behavior.exportStatus = 401
    await expect(run().promise).rejects.toBeInstanceOf(DelegatedAuthRequiredError)
  })

  it('treats a corrupt or oversized exported package as partial coverage, not a crash', async () => {
    behavior.downloadBody = Buffer.from('this is not a zip').toString('base64')
    const corrupt = await run().promise
    expect(corrupt.metadata.source).toBe('dataverse-metadata')
    expect(corrupt.metadata.coverage.find((entry) => entry.area === 'Solution package')!.detail).toContain('could not be exported or read')
  })

  it('reports a failed Dataverse section as unavailable with a static reason, never as empty data', async () => {
    behavior.failSet = 'appmodules'
    const result = await run({ includePackage: false }).promise
    const coverage = result.metadata.coverage.find((entry) => entry.area === 'Dataverse: Model-driven apps')!
    expect(coverage.status).toBe('unavailable')
    expect(JSON.stringify(result)).not.toContain('raw upstream failure text')
    expect(result.metadata.live!.timestamps.some((item) => item.kind === 'model-driven-app')).toBe(false)
  })

  it('stops promptly when cancelled and sends no further requests', async () => {
    const { promise, controller } = run()
    controller.abort()
    await expect(promise).rejects.toBeDefined()
    const after = calls.length
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls.length).toBe(after)
  })

  it('resolves the organization from fresh discovery for the selected tenant, never from the request', async () => {
    await run({ includePackage: false }).promise
    expect(mocks.resolve).toHaveBeenCalledWith({ tenantId: '11111111-1111-4111-8111-111111111111', environmentId: '22222222-2222-4222-8222-222222222222' })
  })
})
