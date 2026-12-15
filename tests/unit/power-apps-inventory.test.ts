import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { summarizeInventoryCounts } from '@/lib/power-platform/inventoryCounts'
import {
  classifyPowerApp, describePowerAppCoverage, isPowerAppKindUnavailable, parsePowerAppKindFilter,
  powerAppKindFilterOrder, summarizePowerAppsFromCountRows, taggedPowerAppKind, type PowerAppTypeStatus,
} from '@/lib/power-platform/powerAppKinds'
import { countPowerApps, listEnvironmentPowerApps } from '@/lib/power-platform/powerAppsInventory.server'
import {
  buildEnvironmentAppsQuery, buildPowerAppCountQuery, isValidInventoryEnvironmentId, POWER_APP_QUERY_GROUPS, tagPowerAppRow,
} from '@/lib/power-platform/powerAppsInventoryQuery'

const ENV = '00000000-0000-4000-8000-000000000001'

describe('Power Apps kinds', () => {
  it('classifies every inventory app type and keeps unknown types visible', () => {
    expect(classifyPowerApp('microsoft.powerapps/canvasapps').kind).toBe('canvas')
    expect(classifyPowerApp('Microsoft.PowerApps/ModelDrivenApps').kind).toBe('model-driven')
    expect(classifyPowerApp('microsoft.powerapps/codeapps', 'byocApp')).toMatchObject({ kind: 'code', detail: '' })
    expect(classifyPowerApp('microsoft.powerapps/codeapps', 'vibeApp')).toMatchObject({ kind: 'code', detail: 'Vibe app' })
    expect(classifyPowerApp('microsoft.powerapps/apps', 'microsoftApp').kind).toBe('managed')
    expect(classifyPowerApp('microsoft.powerapps/apps', 'appBuilderApp').kind).toBe('app-builder')
    expect(classifyPowerApp('microsoft.powerapps/apps', 'somethingNew')).toMatchObject({ kind: 'other', label: 'App (somethingNew)' })
    expect(classifyPowerApp('microsoft.powerapps/futureapps')).toMatchObject({ kind: 'other', label: 'futureapps' })
  })

  it('sums count rows of every app type and ignores other resources', () => {
    const summary = summarizePowerAppsFromCountRows([
      { type: 'microsoft.powerapps/canvasapps', subType: '', resourceCount: 7 },
      { type: 'microsoft.powerapps/modeldrivenapps', subType: '', resourceCount: 2 },
      { type: 'microsoft.powerapps/codeapps', subType: 'vibeApp', resourceCount: 3 },
      { type: 'microsoft.powerapps/apps', subType: 'microsoftApp', resourceCount: 4 },
      { type: 'microsoft.powerapps/apps', subType: 'appBuilderApp', resourceCount: 5 },
      { type: 'microsoft.powerapps/futureapps', subType: '', resourceCount: 1 },
      { type: 'microsoft.powerautomate/cloudflows', resourceCount: 99 },
    ])
    expect(summary).toEqual({
      canvasApps: 7, modelDrivenApps: 2, codeApps: 3, managedApps: 4, appBuilderApps: 5, otherApps: 1, totalApps: 22,
    })
  })

  it('counts Power Pages by the real inventory type and never as an app', () => {
    const counts = summarizeInventoryCounts([
      { type: 'microsoft.powerpages/sites', envId: 'e', resourceCount: 3 },
      { type: 'microsoft.powerapps/canvasapps', envId: 'e', resourceCount: 2 },
      { type: 'microsoft.powerautomate/cloudflows', envId: 'e', resourceCount: 5 },
      { type: 'microsoft.copilotstudio/agents', envId: 'e', resourceCount: 1 },
    ])
    expect(counts).toMatchObject({ powerPages: 3, canvasApps: 2, flows: 5, agents: 1, totalApps: 2 })
  })

  it('always offers the primary filters and shows other kinds only when present', () => {
    expect(powerAppKindFilterOrder({ canvas: 1 })).toEqual(['canvas', 'model-driven', 'code', 'managed', 'app-builder'])
    expect(powerAppKindFilterOrder({ other: 2 })).toContain('other')
    expect(parsePowerAppKindFilter('Model-Driven')).toBe('model-driven')
    expect(parsePowerAppKindFilter('bogus')).toBe('all')
  })

  it('tags rows with their kind and reads the tag back', () => {
    const tagged = tagPowerAppRow({ type: 'microsoft.powerapps/apps', properties: { subType: 'microsoftApp' } })
    expect(tagged).toMatchObject({ _kind: 'managed', _appKind: 'Managed', _kindLabel: 'Managed app' })
    expect(taggedPowerAppKind(tagged)).toBe('managed')
    expect(taggedPowerAppKind({ _kind: 'nonsense' })).toBeNull()
  })

  it('reports an unreadable type as unknown, not zero, and a capped type as truncated', () => {
    const statuses: PowerAppTypeStatus[] = [
      { id: 'code', resourceType: 'microsoft.powerapps/codeapps', label: 'Code apps', kinds: ['code'], status: 'unavailable', count: 0, truncated: false, reason: 'access_denied' },
      { id: 'canvas', resourceType: 'microsoft.powerapps/canvasapps', label: 'Canvas apps', kinds: ['canvas'], status: 'ok', count: 1000, truncated: true },
    ]
    const issues = describePowerAppCoverage(statuses)
    expect(issues).toEqual([
      expect.objectContaining({ label: 'Code apps', state: 'unavailable', reason: 'access was denied' }),
      expect.objectContaining({ label: 'Canvas apps', state: 'truncated', count: 1000 }),
    ])
    expect(isPowerAppKindUnavailable(statuses, 'code')).toBe(true)
    expect(isPowerAppKindUnavailable(statuses, 'canvas')).toBe(false)
  })
})

describe('Power Apps inventory queries', () => {
  it('refuses an environment ID that is not a GUID before any query is built', () => {
    expect(isValidInventoryEnvironmentId(ENV)).toBe(true)
    expect(isValidInventoryEnvironmentId(`Default-${ENV}`)).toBe(true)
    expect(isValidInventoryEnvironmentId("x' or 1==1")).toBe(false)
    expect(() => buildEnvironmentAppsQuery(POWER_APP_QUERY_GROUPS[0], "x' or 1==1", { top: 10 })).toThrow()
    expect(() => buildPowerAppCountQuery('not-a-guid')).toThrow()
  })

  it('queries all four app types plus a catch-all for types added later', () => {
    expect(POWER_APP_QUERY_GROUPS.map(group => group.id)).toEqual(['canvas', 'model-driven', 'code', 'apps', 'unrecognized'])
    const catchAll = buildEnvironmentAppsQuery(POWER_APP_QUERY_GROUPS[4], ENV, { top: 5 })
    expect(JSON.stringify(catchAll)).toContain('startswith')
    expect(JSON.stringify(catchAll)).toContain('!in~')
  })
})

function queryResponse(rows: unknown[], skipToken?: string) {
  return Response.json({ data: rows, ...(skipToken ? { skipToken } : {}) })
}

describe('listEnvironmentPowerApps', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the types that answered when one type fails, and says which failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = String(init.body)
      if (body.includes('codeapps')) return new Response('private upstream text', { status: 403 })
      if (body.includes('canvasapps')) return queryResponse([{ name: 'a', type: 'microsoft.powerapps/canvasapps' }])
      return queryResponse([])
    }))

    const result = await listEnvironmentPowerApps({ token: 't', environmentId: ENV })

    expect(result.rows).toHaveLength(1)
    const code = result.typeStatus.find(status => status.id === 'code')
    expect(code).toMatchObject({ status: 'unavailable', count: 0, reason: 'access_denied' })
    expect(result.typeStatus.find(status => status.id === 'canvas')).toMatchObject({ status: 'ok', count: 1, truncated: false })
    expect(JSON.stringify(result)).not.toContain('private upstream text')
  })

  it('reports a type that reaches the page cap as truncated', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = String(init.body)
      return body.includes('modeldrivenapps') ? queryResponse([{ name: 'm' }], `token-${Math.random()}`) : queryResponse([])
    }))

    const result = await listEnvironmentPowerApps({ token: 't', environmentId: ENV, maxPages: 2 })

    expect(result.typeStatus.find(status => status.id === 'model-driven')).toMatchObject({ status: 'ok', count: 2, truncated: true })
  })

  it('reports a failed count query as unavailable rather than as zero apps', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429, headers: { 'Retry-After': '30' } })))

    const result = await countPowerApps({ token: 't' })

    expect(result.rows).toEqual([])
    expect(result.status).toMatchObject({ status: 'unavailable', reason: 'rate_limited', retryAfterSeconds: 30 })
  })
})
