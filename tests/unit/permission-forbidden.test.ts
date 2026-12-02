import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/csrf', () => ({ validateCsrf: () => ({ ok: true }) }))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/dal/tenant-context', () => ({ getRequestedTenantId: async () => null }))

import { FORBIDDEN_RESPONSE, requirePermission } from '@/lib/api-auth'
import { resolveAccessState } from '@/lib/accessState'

const session = (role: string) => ({ user: { email: 'someone@contoso.example', role } }) as never

describe('requirePermission', () => {
  it('names the permission that was checked, and nothing else about the caller', async () => {
    const denied = requirePermission(session('viewer'), 'audit.view')
    expect(denied?.status).toBe(403)
    const body = await denied!.json()
    expect(body).toMatchObject({ error: 'Forbidden', code: 'portal_permission_required', requiredPermission: 'audit.view' })
    expect(JSON.stringify(body)).not.toMatch(/someone@|contoso|viewer/)
  })

  it('lets a role that holds the permission through', () => {
    expect(requirePermission(session('operator'), 'audit.view')).toBeNull()
    expect(requirePermission(session('admin'), 'rbac.manage')).toBeNull()
    expect(requirePermission(session('viewer'), 'rbac.manage')?.status).toBe(403)
  })

  it('keeps the plain admin-only 403 body unchanged for routes that do not name a permission', async () => {
    expect(await FORBIDDEN_RESPONSE().json()).toEqual({
      error: 'Forbidden',
      message: 'Insufficient permissions. Admin access required.',
    })
  })

  it('produces a body the access mapper turns into the exact permission and roles', async () => {
    const body = await requirePermission(session('viewer'), 'rbac.manage')!.json()
    const state = resolveAccessState({ status: 403, body }, { subject: 'the storage health panel' })
    expect(state?.cause).toBe('portal_permission')
    expect(state?.requirement).toBe('rbac.manage: Portal Admin')
  })
})
