import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/dal/tenant-context', () => ({ getRequestedTenantId: async () => null }))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))

describe('verifyAuth', () => {
  beforeEach(() => {
    mocks.auth.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it('treats a failed session lookup as signed out', async () => {
    mocks.auth.mockRejectedValue(new Error('session store unavailable'))
    const { verifyAuth } = await import('@/lib/api-auth')

    await expect(verifyAuth()).resolves.toBeNull()
  })

  it('lets Next.js dynamic-rendering signals through instead of reporting them as auth errors', async () => {
    const dynamicUsage = Object.assign(new Error("Dynamic server usage: Route /x couldn't be rendered statically because it used `headers`"), {
      digest: 'DYNAMIC_SERVER_USAGE',
    })
    mocks.auth.mockRejectedValue(dynamicUsage)
    const { verifyAuth } = await import('@/lib/api-auth')

    await expect(verifyAuth()).rejects.toBe(dynamicUsage)
    expect(console.error).not.toHaveBeenCalled()
  })
})
