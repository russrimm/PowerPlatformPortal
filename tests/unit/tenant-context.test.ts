import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  values: new Map<string, string>(),
  requestHeaders: new Headers(),
  home: '11111111-1111-4111-8111-111111111111',
  selected: '22222222-2222-4222-8222-222222222222',
  other: '33333333-3333-4333-8333-333333333333',
  account: null as string | null,
}))
vi.mock('@/lib/accountTenant', () => ({
  getAccountTenantId: async () => state.account,
  getAccountPreferenceKey: async () => state.account,
}))
vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  headers: async () => state.requestHeaders,
  cookies: async () => ({
    get: (name: string) => {
      const value = state.values.get(name)
      return value === undefined ? undefined : { name, value }
    },
    set: ({ name, value }: { name: string; value: string }) => state.values.set(name, value),
    delete: (name: string) => state.values.delete(name),
  }),
}))
vi.mock('@/lib/tenants/registry', () => ({
  getHomeTenantId: () => state.home,
  getTenant: async (id: string) => [state.home, state.selected, state.other].includes(id)
    ? { tenantId: id }
    : null,
}))

import {
  clearActiveTenantCookie,
  getActiveTenantId,
  getRequestedTenantId,
  setActiveTenantCookie,
} from '@/lib/dal/tenant-context'

describe('application-isolated tenant selection', () => {
  beforeEach(() => {
    state.values.clear()
    state.account = null
    state.requestHeaders = new Headers()
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE', 'powerplatformportal')
    vi.stubEnv('AUTH_COOKIE_NAMESPACE', 'powerplatformportal')
    vi.stubEnv('NEXTAUTH_COOKIE_NAMESPACE', '')
  })

  it('does not import another localhost portal’s tenant when this app has no selection', async () => {
    state.values.set('portal_active_tenant', state.other)
    state.values.set('__Host-portal_active_tenant', state.other)

    await expect(getActiveTenantId()).resolves.toBe(state.home)
    await expect(getRequestedTenantId()).resolves.toBe(state.home)
  })

  it('keeps the selected tenant after another portal overwrites its own cookie', async () => {
    state.values.set('__Host-portal_active_tenant', state.other)
    await setActiveTenantCookie(state.selected)
    state.values.set('portal_active_tenant', state.other)

    await expect(getActiveTenantId()).resolves.toBe(state.selected)
    await expect(getRequestedTenantId()).resolves.toBe(state.selected)
    expect(state.values.get('portal-powerplatformportal_active_tenant')).toBe(state.selected)
    expect(state.values.get('__Host-portal_active_tenant')).toBe(state.other)
  })

  it('does not let a stale secure cookie override a new development selection', async () => {
    state.values.set('__Host-portal-powerplatformportal_active_tenant', state.other)
    await setActiveTenantCookie(state.selected)

    await expect(getActiveTenantId()).resolves.toBe(state.selected)
    await expect(getRequestedTenantId()).resolves.toBe(state.selected)
  })

  it('reads and writes the isolated secure selection in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    state.values.set('portal-powerplatformportal_active_tenant', state.other)
    state.values.set('__Host-portal_active_tenant', state.other)
    await setActiveTenantCookie(state.selected)

    await expect(getActiveTenantId()).resolves.toBe(state.selected)
    expect(state.values.get('__Host-portal-powerplatformportal_active_tenant')).toBe(state.selected)
    expect(state.values.get('__Host-portal_active_tenant')).toBe(state.other)
  })

  it('clears only this app’s tenant preferences, not another portal’s selection', async () => {
    state.values.set('portal_active_tenant', state.other)
    state.values.set('__Host-portal_active_tenant', state.other)
    state.values.set('portal-powerplatformportal_active_tenant', state.selected)
    state.values.set('__Host-portal-powerplatformportal_active_tenant', state.selected)

    await clearActiveTenantCookie()

    expect(state.values.get('portal_active_tenant')).toBe(state.other)
    expect(state.values.get('__Host-portal_active_tenant')).toBe(state.other)
    expect(state.values.has('portal-powerplatformportal_active_tenant')).toBe(false)
    expect(state.values.has('__Host-portal-powerplatformportal_active_tenant')).toBe(false)
  })

  it('preserves explicit per-request tenant overrides without changing the saved selection', async () => {
    state.values.set('portal-powerplatformportal_active_tenant', state.selected)
    state.requestHeaders.set('x-portal-request-url', `http://localhost:3101/api/report?tenant=${state.other}`)

    await expect(getActiveTenantId()).resolves.toBe(state.other)
    await expect(getRequestedTenantId(state.home)).resolves.toBe(state.home)
    expect(state.values.get('portal-powerplatformportal_active_tenant')).toBe(state.selected)
  })

  it('keeps the default cookie name for installations without a configured namespace', async () => {
    vi.stubEnv('AUTH_COOKIE_NAMESPACE', '')
    vi.stubEnv('NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE', '')
    await setActiveTenantCookie(state.selected)

    expect(state.values.get('portal_active_tenant')).toBe(state.selected)
    await expect(getActiveTenantId()).resolves.toBe(state.selected)
  })

  it('defaults a new account to its verified organization, not the configured old tenant', async () => {
    state.account = state.selected
    state.values.set('portal-powerplatformportal_active_tenant', state.home)
    await expect(getActiveTenantId()).resolves.toBe(state.selected)
    await expect(getRequestedTenantId()).resolves.toBe(state.selected)
  })

  it('isolates saved authorized selections across account organizations', async () => {
    state.account = state.home
    await setActiveTenantCookie(state.other)
    await expect(getActiveTenantId()).resolves.toBe(state.other)
    state.account = state.selected
    await expect(getActiveTenantId()).resolves.toBe(state.selected)
    await setActiveTenantCookie(state.home)
    await expect(getRequestedTenantId()).resolves.toBe(state.home)
    await clearActiveTenantCookie()
    await expect(getRequestedTenantId()).resolves.toBe(state.selected)
    state.account = state.home
    await expect(getRequestedTenantId()).resolves.toBe(state.other)
  })
})
