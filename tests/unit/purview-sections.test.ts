import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/power-platform/purview/client.server', () => ({ purviewRequest: mocks.request }))

import { buildSearchBody, runLineage, runSearch } from '@/lib/power-platform/purview/explore.server'
import { SECTIONS, getSection } from '@/lib/power-platform/purview/registry'
import { MAX_PAGES, PAGE_SIZE, runSection } from '@/lib/power-platform/purview/sections.server'
import { SECTION_IDS, type PurviewSectionId } from '@/lib/power-platform/purview/types'

const ok = (data: unknown) => ({ ok: true as const, status: 200, data })
const refused = (httpStatus: number, errorCode: string | null = null) => ({ ok: false as const, kind: 'http' as const, httpStatus, errorCode })

function ctx(id: PurviewSectionId, domainNames = new Map<string, string>()) {
  const def = getSection(id)
  return { token: 'token', def, host: def.scope === 'tenant' ? 'api.purview-service.microsoft.com' : 'demo-account.purview.azure.com', domainNames }
}
const paths = () => mocks.request.mock.calls.map((call) => String(call[2]))

beforeEach(() => {
  mocks.request.mockReset()
})

describe('section registry', () => {
  it('has exactly one definition per section id, each naming its API version, maturity, and role', () => {
    expect(SECTIONS.map((section) => section.id).sort()).toEqual([...SECTION_IDS].sort())
    for (const section of SECTIONS) {
      expect(section.apiVersion, section.id).toMatch(/^\d{4}-\d{2}-\d{2}(-preview)?$/)
      expect(section.maturity === 'preview', section.id).toBe(section.apiVersion.endsWith('-preview'))
      expect(section.role.length, section.id).toBeGreaterThan(5)
    }
  })

  it('reads Unified Catalog sections from the tenant endpoint and Data Map sections from the selected account', () => {
    for (const section of SECTIONS) {
      expect(section.scope, section.id).toBe(section.surface === 'Unified Catalog' || section.surface === 'Data Estate Health' ? 'tenant' : 'account')
    }
  })
})

describe('paging', () => {
  it('follows a continuation token but never the upstream nextLink itself', async () => {
    mocks.request
      .mockResolvedValueOnce(ok({ value: [{ name: 'root' }], nextLink: 'https://evil.test/account/collections?api-version=x&$skipToken=tok1' }))
      .mockResolvedValueOnce(ok({ value: [{ name: 'child', parentCollection: { referenceName: 'root' } }] }))
    const result = await runSection(ctx('collections'))
    expect(result.status).toBe('available')
    expect(result.rows.map((row) => row.path)).toEqual(['root', 'root / child'])
    expect(paths()[1]).toContain('%24skipToken=tok1')
    for (const call of mocks.request.mock.calls) expect(call[1]).toBe('demo-account.purview.azure.com')
  })

  it('keeps what it read and says the list is partial when a later page fails', async () => {
    mocks.request
      .mockResolvedValueOnce(ok({ value: [{ name: 'root' }], nextLink: '?$skipToken=tok1' }))
      .mockResolvedValueOnce(refused(500))
    const result = await runSection(ctx('collections'))
    expect(result).toMatchObject({ status: 'available', truncated: true })
    expect(result.note).toContain('partial')
  })

  it('stops at the page cap and reports truncation instead of silently dropping records', async () => {
    const page = Array.from({ length: PAGE_SIZE }, (_, index) => ({ id: `t${index}`, name: `Term ${index}` }))
    mocks.request.mockResolvedValue(ok({ value: page }))
    const result = await runSection(ctx('terms'))
    expect(mocks.request).toHaveBeenCalledTimes(MAX_PAGES)
    expect(result.truncated).toBe(true)
    expect(result.rows.length).toBe(MAX_PAGES * PAGE_SIZE)
    expect(result.note).toContain('first')
    expect(paths()[1]).toContain('skip=50')
  })
})

describe('failures stay visible', () => {
  it('names the role when Purview refuses a whole section and keeps the short error code', async () => {
    mocks.request.mockResolvedValue(refused(403, 'Unauthorized'))
    const result = await runSection(ctx('dataProducts'))
    expect(result).toMatchObject({ status: 'no_access', rows: [], errorCode: 'Unauthorized', httpStatus: 403 })
    expect(result.note).toContain('Global Catalog Reader')
  })

  it('reports an unprovisioned service separately from a role gap and an outage', async () => {
    mocks.request.mockResolvedValueOnce(refused(404))
    expect((await runSection(ctx('domains'))).status).toBe('not_provisioned')
    mocks.request.mockResolvedValue(refused(503))
    expect((await runSection(ctx('health'))).status).toBe('unavailable')
  })

  it('does not call an empty answer "no access"', async () => {
    mocks.request.mockResolvedValue(ok({ value: [] }))
    const result = await runSection(ctx('workflows'))
    expect(result.status).toBe('empty')
    expect(result.note).toContain('Workflows returned nothing')
  })

  it('lists scans for the sources it can read and says how many it could not', async () => {
    mocks.request.mockImplementation(async (_token: string, _host: string, path: string) => {
      if (path.startsWith('/scan/datasources?')) return ok({ value: [{ name: 'a', kind: 'AzureSqlDatabase' }, { name: 'b', kind: 'Dataverse' }] })
      if (path.includes('/datasources/a/')) return ok({ value: [{ name: 'weekly', lastRunResult: { status: 'Succeeded' } }] })
      return refused(403)
    })
    const result = await runSection(ctx('scans'))
    expect(result.status).toBe('available')
    expect(result.rows).toHaveLength(1)
    expect(result.note).toContain('1 of 2')
  })

  it('reports no access when every scan listing is refused, and encodes the data source name', async () => {
    mocks.request.mockImplementation(async (_token: string, _host: string, path: string) =>
      path.startsWith('/scan/datasources?') ? ok({ value: [{ name: 'my source/1' }] }) : refused(403))
    const result = await runSection(ctx('scans'))
    expect(result.status).toBe('no_access')
    expect(result.note).toContain('Data Source Administrator')
    expect(paths().some((path) => path.startsWith('/scan/datasources/my%20source%2F1/scans'))).toBe(true)
  })

  it('shows scan configuration that is readable and names the parts that are not', async () => {
    mocks.request.mockImplementation(async (_token: string, _host: string, path: string) => {
      if (path.startsWith('/scan/integrationruntimes')) return ok({ value: [{ name: 'WebScanIR', kind: 'Managed' }] })
      return refused(403)
    })
    const result = await runSection(ctx('scanning'))
    expect(result.status).toBe('available')
    expect(result.rows[0]).toMatchObject({ name: 'WebScanIR', detail: 'Managed' })
    expect(result.note).toContain('credentials (no access)')
  })

  it('reads Unified Catalog data when only some health calls succeed', async () => {
    mocks.request.mockImplementation(async (_token: string, _host: string, path: string) =>
      path.includes('/assessments') ? refused(403) : ok({ value: [{ id: 'c1', name: 'Data quality', score: 71, targetScore: 80, status: 'NotStarted' }] }))
    const result = await runSection(ctx('health'))
    expect(result.rows[0]).toMatchObject({ kind: 'Control', score: 71, targetScore: 80 })
    expect(result.note).toContain('assessments')
  })
})

describe('interactive reads', () => {
  const GUID = '11111111-1111-4111-8111-111111111111'

  it('reports an unknown asset as empty lineage, not as a missing account', async () => {
    mocks.request.mockResolvedValue(refused(404, 'ATLAS-404-00-005'))
    const result = await runLineage('token', 'demo-account.purview.azure.com', GUID, 'BOTH', 3)
    expect(result).toMatchObject({ status: 'empty', httpStatus: 404, errorCode: 'ATLAS-404-00-005', nodes: [] })
    expect(result.note).toContain('does not know this asset')
  })

  it('requests lineage with the asset id in the path and a clamped depth, and reports a refusal as no access', async () => {
    mocks.request.mockResolvedValueOnce(ok({ baseEntityGuid: GUID, guidEntityMap: { [GUID]: { typeName: 't', attributes: { name: 'base' } } }, relations: [] }))
    const first = await runLineage('token', 'demo-account.purview.azure.com', GUID, 'INPUT', 99)
    expect(paths()[0]).toBe(`/datamap/api/atlas/v2/lineage/${GUID}?api-version=2023-09-01&direction=INPUT&depth=5&width=6`)
    expect(first.status).toBe('empty')
    expect(first.nodes).toHaveLength(1)

    mocks.request.mockResolvedValueOnce(refused(403, 'Unauthorized'))
    const denied = await runLineage('token', 'demo-account.purview.azure.com', GUID, 'BOTH', 3)
    expect(denied).toMatchObject({ status: 'no_access', httpStatus: 403 })
    expect(denied.note).toContain('Data Reader')
  })

  it('maps a refused search to a status that names the role, and flags more pages from the total', async () => {
    mocks.request.mockResolvedValueOnce(refused(403))
    const denied = await runSearch('token', { host: 'api.purview-service.microsoft.com', keywords: '', filters: {}, limit: 25, offset: 0 })
    expect(denied.status).toBe('no_access')
    expect(denied.note).toContain('Data Reader')

    mocks.request.mockResolvedValueOnce(ok({ '@search.count': 60, '@search.count.approximate': true, value: [{ id: GUID, name: 'Orders' }] }))
    const page = await runSearch('token', { host: 'api.purview-service.microsoft.com', keywords: 'o', filters: {}, limit: 25, offset: 0 })
    expect(page).toMatchObject({ status: 'available', total: 60, approximate: true, hasMore: true })
  })
})

describe('request shape', () => {
  it('asks the asset search for facets only and sends the documented api-version', async () => {
    mocks.request.mockResolvedValue(ok({ '@search.count': 0, '@search.facets': {} }))
    const result = await runSection(ctx('assets'))
    const [, , path, init] = mocks.request.mock.calls[0]
    expect(path).toBe('/datamap/api/search/query?api-version=2023-09-01')
    expect(init).toMatchObject({ method: 'POST', body: { keywords: '*', limit: 1 } })
    expect(result.status).toBe('empty')
    expect(result.note).toContain('Data Reader')
  })

  it('builds the search body from validated fields only and clamps paging', () => {
    expect(buildSearchBody({ keywords: '  ', filters: {}, limit: 25, offset: 0 })).toEqual({ keywords: '*', limit: 25, offset: 0 })
    expect(buildSearchBody({ keywords: 'orders', filters: { entityType: 'dataverse_table' }, limit: 500, offset: -4 }))
      .toEqual({ keywords: 'orders', limit: 50, offset: 0, filter: { entityType: 'dataverse_table' } })
    expect(buildSearchBody({ keywords: 'x', filters: { entityType: 'a', classification: 'B' }, limit: 10, offset: 9999 }))
      .toEqual({ keywords: 'x', limit: 10, offset: 1000, filter: { and: [{ entityType: 'a' }, { classification: 'B' }] } })
  })
})
