import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inventoryAppName, inventoryAppPlayUrl, inventoryQuarantineState } from '@/lib/power-platform/inventoryApp'

const auth = vi.hoisted(() => ({
  verify: vi.fn(), tokens: vi.fn(), delegated: vi.fn(), tenant: vi.fn(), presetToken: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: auth.verify,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/getServerToken', () => ({ getServerTokens: auth.tokens }))
vi.mock('@/lib/ppToken', () => ({
  getPowerPlatformDelegatedToken: auth.delegated,
  getDataverseDelegatedToken: vi.fn(),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({ authorizeTenant: auth.tenant }))
vi.mock('@/lib/graphClient', () => ({ getPowerPlatformTokenForUser: auth.presetToken, getBapTokenForUser: vi.fn() }))

import { GET } from '@/app/api/power-platform/inventory-reports/[reportId]/route'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'

const appId = '11111111-1111-4111-8111-111111111111'
const environmentId = '22222222-2222-4222-8222-222222222222'
const tenantId = '33333333-3333-4333-8333-333333333333'
const row = { appId, environmentId, tenantId, displayName: 'Fixture app', isQuarantined: false }
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  auth.verify.mockResolvedValue({ user: { role: 'viewer' } })
  auth.tokens.mockResolvedValue({ refreshToken: 'fixture-only-refresh' })
  auth.delegated.mockResolvedValue('fixture-only-delegated')
})
afterEach(() => vi.unstubAllGlobals())

describe('Inventory app launch links', () => {
  it('uses the Code Apps player with the exact app, environment and tenant', () => {
    expect(inventoryAppPlayUrl('code-apps', row)).toBe(
      `https://apps.powerapps.com/play/e/${environmentId}/app/${appId}?tenantid=${tenantId}`,
    )
    expect(inventoryAppPlayUrl('code-apps', { ...row, environmentId: `Default-${tenantId}`, tenantId: undefined }))
      .toBe(`https://apps.powerapps.com/play/e/Default-${tenantId}/app/${appId}`)
    expect(inventoryAppPlayUrl('code-apps', { ...row, environmentId: appId }))
      .not.toBe(inventoryAppPlayUrl('code-apps', row))
  })

  it.each(['app-builder-apps', 'canvas-apps', 'code-apps-by-subtype'])('does not invent a player for %s', report => {
    expect(inventoryAppPlayUrl(report, row)).toBeNull()
  })

  it('offers the player in the all-apps report only for code apps', () => {
    const codeRow = { ...row, resourceType: 'microsoft.powerapps/codeapps' }
    expect(inventoryAppPlayUrl('power-apps', codeRow))
      .toBe(`https://apps.powerapps.com/play/e/${environmentId}/app/${appId}?tenantid=${tenantId}`)
    for (const resourceType of ['microsoft.powerapps/apps', 'microsoft.powerapps/canvasapps', 'microsoft.powerapps/modeldrivenapps', undefined]) {
      expect(inventoryAppPlayUrl('power-apps', { ...codeRow, resourceType })).toBeNull()
    }
  })

  it.each([
    { appId: undefined }, { appId: '../../bad' }, { environmentId: '' },
    { environmentId: `${environmentId}/../other` }, { environmentId: ` ${environmentId}` },
    { tenantId: 'bad&redirect=https://example.test' }, { tenantId: 123 },
    { isQuarantined: true }, { isQuarantined: 'true' }, { isQuarantined: 1 }, { isQuarantined: '1' },
  ])('withholds launch for missing, invalid, or quarantined metadata: %j', change => {
    expect(inventoryAppPlayUrl('code-apps', { ...row, ...change })).toBeNull()
  })

  it('keeps missing quarantine metadata distinct from false and names usable without IDs', () => {
    expect(inventoryQuarantineState(undefined)).toBeNull()
    expect(inventoryQuarantineState('false')).toBe(false)
    expect(inventoryAppName({ appId })).toBe(appId)
    expect(inventoryAppName({})).toBe('Untitled app')
  })
})

describe.each(['code-apps', 'app-builder-apps', 'power-apps'])('%s report transport', reportId => {
  function request() {
    return GET(new NextRequest(`https://portal.example.test/api/power-platform/inventory-reports/${reportId}`),
      { params: Promise.resolve({ reportId }) })
  }

  it('projects app and tenant identity through the real handler and retains pagination', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      expect(url).toBe(INVENTORY_QUERY_URL)
      expect(init?.method).toBe('POST')
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer fixture-only-delegated' })
      const query = JSON.parse(String(init?.body))
      const projection = query.Clauses.find((clause: { $type: string }) => clause.$type === 'project')
      expect(projection.FieldList).toEqual(expect.arrayContaining([
        'appId = name', 'tenantId', 'environmentId = properties.environmentId',
      ]))
      if (reportId === 'power-apps') {
        // Every Power Apps type, including ones added later, with the raw type and subtype kept.
        expect(query.Clauses[0]).toMatchObject({ Operator: 'startswith', Values: ["'microsoft.powerapps/'"] })
        expect(projection.FieldList).toEqual(expect.arrayContaining(['resourceType = type', 'subType = properties.subType']))
      } else {
        expect(query.Clauses[0].Values).toEqual([
          reportId === 'code-apps' ? "'microsoft.powerapps/codeapps'" : "'microsoft.powerapps/apps'",
        ])
      }
      return Response.json({ data: [row], count: 1, skipToken: 'fixture-next-page' })
    })
    const response = await request()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: [row], hasMore: true, skipToken: 'fixture-next-page' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(auth.tenant).not.toHaveBeenCalled()
    expect(auth.presetToken).not.toHaveBeenCalled()
  })

  it('authenticates before obtaining credentials or making provider calls', async () => {
    auth.verify.mockResolvedValue(null)
    expect((await request()).status).toBe(401)
    expect(auth.tokens).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves delegated consent failures without any app-only retry', async () => {
    auth.delegated.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'private fixture detail'))
    const response = await request()
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: 'reauth_required' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not turn a provider denial into an inventory result', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: { code: 'AccessDenied' } }, { status: 403 }))
    const response = await request()
    expect(response.status).toBe(403)
    expect(await response.json()).not.toHaveProperty('data')
  })
})
