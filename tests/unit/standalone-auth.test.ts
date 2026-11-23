import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifySession: vi.fn(), redirect: vi.fn() }))
vi.mock('@/lib/dal/session', () => ({ verifySession: mocks.verifySession }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@/app/HomeClient', () => ({ default: () => null }))
import PowerPlatformLayout from '@/app/power-platform/layout'
import Home from '@/app/page'

describe('standalone page authentication boundary', () => {
  beforeEach(() => {
    mocks.verifySession.mockReset()
    mocks.redirect.mockReset().mockImplementation(() => { throw new Error('redirect:/') })
  })
  it('redirects an unauthenticated visitor rather than rendering protected pages', async () => {
    mocks.verifySession.mockResolvedValue(null)
    await expect(PowerPlatformLayout({ children: 'private feature' })).rejects.toThrow('redirect:/')
    expect(mocks.redirect).toHaveBeenCalledWith('/')
  })
  it('retains the feature content for a real authenticated session', async () => {
    mocks.verifySession.mockResolvedValue({ user: { email: 'admin@example.test', role: 'viewer' } })
    await expect(PowerPlatformLayout({ children: 'feature content' })).resolves.toBe('feature content')
    expect(mocks.redirect).not.toHaveBeenCalled()
  })

  it('shows an explicit setup error without exposing credential values', () => {
    for (const name of [
      'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET',
      'AUTH_AZURE_AD_TENANT_ID', 'AUTH_AZURE_AD_CLIENT_ID', 'AUTH_AZURE_AD_CLIENT_SECRET',
      'AUTH_MICROSOFT_ENTRA_ID_ID', 'AUTH_MICROSOFT_ENTRA_ID_SECRET',
    ]) vi.stubEnv(name, '')
    const page = Home()
    expect(page.props.setupError).toContain('Setup required')
    expect(page.props.setupError).toContain('AZURE_CLIENT_SECRET')
    expect(page.props.setupError).toContain('No live tenant connection is configured')
  })
})
