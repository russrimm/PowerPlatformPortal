import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifyAuth: vi.fn(), token: vi.fn(), hasPermission: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  hasPermissionForSession: mocks.hasPermission,
  requireCsrf: () => null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
  FORBIDDEN_RESPONSE: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
  reauthRequiredResponse: () => Response.json({ error: 'reauth_required' }, { status: 401 }),
  createErrorResponse: (message: string, status: number) => Response.json({ error: message }, { status }),
}))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/dataverseDelegated', () => ({ getUserDataverseToken: mocks.token }))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string) => prefix,
  keyForRefresh: async (key: string) => key,
  isRefreshRequest: (request: { url: string }) => new URL(request.url).searchParams.get('refresh') === 'true',
  cache10min: <T,>(_key: string, load: () => Promise<T>) => load(),
}))

import { GET } from '@/app/api/power-platform/environment-variables/route'
import { combineEnvironmentVariables } from '@/lib/power-platform/environmentVariables'

const SECRET = 100000005
const ORG = 'https://fabrikam-dev.crm.dynamics.com'
const call = (query = `instanceUrl=${encodeURIComponent(ORG)}`) =>
  GET(new Request(`http://localhost/api/power-platform/environment-variables?${query}`))

const definition = (id: string, name: string, type: number, extra: Record<string, unknown> = {}) => ({
  environmentvariabledefinitionid: id,
  schemaname: `fab_${name}`,
  displayname: name,
  type,
  statecode: 0,
  ismanaged: false,
  ...extra,
})

function stubDataverse(options: { valuesStatus?: number } = {}) {
  const urls: string[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = decodeURIComponent(String(input))
    urls.push(url)
    if (url.includes('/environmentvariablevalues')) {
      if (options.valuesStatus) return Response.json({ error: { message: 'private upstream text' } }, { status: options.valuesStatus })
      // A hostile or misconfigured response still must not surface a secret's value.
      return Response.json({
        value: [
          { environmentvariablevalueid: 'v1', value: 'https://api.example.test', ismanaged: false, _environmentvariabledefinitionid_value: '00000000-0000-0000-0000-000000000001' },
          { environmentvariablevalueid: 'v2', value: '/subscriptions/00000000-0000-0000-0000-0000000000aa/vaults/kv', _environmentvariabledefinitionid_value: '00000000-0000-0000-0000-000000000002' },
        ],
      })
    }
    if (url.includes('type eq 100000005')) {
      return Response.json({ value: [definition('00000000-0000-0000-0000-000000000002', 'ApiKey', SECRET, { defaultvalue: 'leaked-default' })] })
    }
    return Response.json({
      value: [definition('00000000-0000-0000-0000-000000000001', 'ApiUrl', 100000000, { defaultvalue: 'https://default.example.test' })],
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  return urls
}

describe('environment variables route', () => {
  beforeEach(() => {
    mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'user.a@example.test' } })
    mocks.hasPermission.mockReturnValue(true)
    mocks.token.mockResolvedValue('test-dataverse-token')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('never requests the default value or the value rows of secret variables', async () => {
    const urls = stubDataverse()

    const response = await call()
    expect(response.status).toBe(200)

    const secretDefinitions = urls.find(url => url.includes('/environmentvariabledefinitions') && url.includes('type eq 100000005'))
    const plainDefinitions = urls.find(url => url.includes('/environmentvariabledefinitions') && url.includes('type ne 100000005'))
    const values = urls.find(url => url.includes('/environmentvariablevalues'))
    expect(secretDefinitions).toBeDefined()
    expect(secretDefinitions).not.toContain('defaultvalue')
    expect(plainDefinitions).toContain('defaultvalue')
    expect(values).toContain('EnvironmentVariableDefinitionId/type ne 100000005')
    expect(urls.every(url => url.startsWith(`${ORG}/api/data/v9.2/`))).toBe(true)
  })

  it('lists a secret by name and type only, even when the service returns its values', async () => {
    stubDataverse()

    const body = await (await call()).json()
    const secret = body.value.find((item: { schemaName?: string }) => item.schemaName === 'fab_ApiKey')
    const plain = body.value.find((item: { schemaName?: string }) => item.schemaName === 'fab_ApiUrl')

    expect(secret).toMatchObject({ isSecret: true, type: 'Secret', defaultValue: null, currentValue: null, hasCurrentValue: false })
    expect(JSON.stringify(body)).not.toContain('leaked-default')
    expect(JSON.stringify(body)).not.toContain('vaults/kv')
    expect(plain).toMatchObject({ isSecret: false, currentValue: 'https://api.example.test', hasCurrentValue: true })
    expect(body).toMatchObject({ count: 2, complete: true, valuesUnavailable: false })
  })

  it('reports an unreadable value list as unknown, not as variables with no value', async () => {
    stubDataverse({ valuesStatus: 500 })

    const body = await (await call()).json()

    expect(body.valuesUnavailable).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.value).toHaveLength(2)
    expect(JSON.stringify(body)).not.toContain('private upstream text')
  })

  it('answers a missing role with a fixed sentence and no upstream text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: '0x80040220', message: 'Principal user alex@contoso.example is missing prvRead' } }, { status: 403 })))

    const response = await call()
    const body = await response.json()

    expect(response.status).toBe(403)
    expect(body.code).toBe('dataverse_role_required')
    expect(body.error.length).toBeLessThan(300)
    expect(JSON.stringify(body)).not.toMatch(/alex@|prvRead/)
  })

  it('rejects a missing or non-Dataverse instance URL before any token is acquired', async () => {
    mocks.token.mockClear()
    expect((await call('')).status).toBe(400)
    expect((await call(`instanceUrl=${encodeURIComponent('https://evil.example.test')}`)).status).toBe(400)
    expect(mocks.token).not.toHaveBeenCalled()
  })
})

describe('combineEnvironmentVariables', () => {
  it('matches value rows to definitions case-insensitively and sorts by display name', () => {
    const rows = combineEnvironmentVariables(
      [definition('AAAAAAAA-0000-0000-0000-000000000001', 'Zeta', 100000000), definition('00000000-0000-0000-0000-000000000002', 'alpha', 100000001)],
      [{ _environmentvariabledefinitionid_value: 'aaaaaaaa-0000-0000-0000-000000000001', value: '5', environmentvariablevalueid: 'v' }],
    )
    expect(rows.map(row => row.displayName)).toEqual(['alpha', 'Zeta'])
    expect(rows[1]).toMatchObject({ currentValue: '5', hasCurrentValue: true })
    expect(rows[0]).toMatchObject({ currentValue: null, hasCurrentValue: false })
  })
})
