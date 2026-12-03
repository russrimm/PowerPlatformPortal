import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ session: vi.fn(), read: vi.fn(), upsert: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/dal/session', () => ({ verifySession: mocks.session }))
vi.mock('@/lib/cosmos/cosmosClient', () => ({
  getCosmosTenantId: () => 'deployment-tenant',
  getCosmosContainers: async () => ({
    userSettingsContainer: {
      item: (id: string, partition: string) => ({ read: async () => mocks.read(id, partition) }),
      items: { upsert: async (doc: unknown) => { mocks.upsert(doc); return { resource: doc } } },
    },
  }),
}))

const HOME = '11111111-1111-4111-8111-111111111111'
const FOREIGN = '33333333-3333-4333-8333-333333333333'
const OID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const session = (tenantId: string, extra: Record<string, unknown> = {}) =>
  ({ user: { email: 'Person@Home.Example', tenantId, objectId: OID, ...extra } })

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('HOME_TENANT_ID', HOME)
  vi.stubEnv('AZURE_TENANT_ID', '')
  vi.stubEnv('AUTH_SIGNIN_TENANT_ID', '')
  mocks.session.mockReset()
  mocks.read.mockReset().mockResolvedValue({ resource: undefined })
  mocks.upsert.mockReset()
})

describe('per-user settings keys', () => {
  it('keeps the email key for operator-tenant identities so existing settings stay readable', async () => {
    const { getUserSettings } = await import('@/lib/dal/userSettings')
    mocks.session.mockResolvedValue(session(HOME))
    await getUserSettings()
    expect(mocks.read).toHaveBeenCalledWith('Person@Home.Example', 'Person@Home.Example')
  })

  it('does not let another tenant read or overwrite settings by asserting the same email', async () => {
    const { getUserSettings, upsertUserSettings } = await import('@/lib/dal/userSettings')
    mocks.session.mockResolvedValue(session(FOREIGN))
    await getUserSettings()
    expect(mocks.read).toHaveBeenCalledWith(`${FOREIGN}:${OID}`, `${FOREIGN}:${OID}`)
    await upsertUserSettings({ settings: {} } as never)
    expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({ id: `${FOREIGN}:${OID}`, userId: `${FOREIGN}:${OID}` }))
  })

  it('fails closed without a verified tenant and object ID', async () => {
    const { getUserSettings } = await import('@/lib/dal/userSettings')
    mocks.session.mockResolvedValue(session(HOME, { objectId: undefined }))
    await expect(getUserSettings()).rejects.toThrow('Unauthorized')
    mocks.session.mockResolvedValue(session(HOME, { tenantId: undefined }))
    await expect(getUserSettings()).rejects.toThrow('Unauthorized')
  })
})
