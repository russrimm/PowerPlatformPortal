import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), permission: vi.fn(), csrf: vi.fn(), query: vi.fn(), cosmos: vi.fn(),
  authorizeTenant: vi.fn(), containers: vi.fn(), audit: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.auth, requirePermission: mocks.permission, requireCsrf: mocks.csrf,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/dal/auditLogs', () => ({ queryAuditLogs: mocks.query }))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  requireAuthorizedTenant: mocks.authorizeTenant,
  authorizeTenant: mocks.authorizeTenant,
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number) { super(message) }
  },
}))
vi.mock('@/lib/cosmos/cosmosClient', () => ({
  isCosmosConfigured: mocks.cosmos,
  getCosmosContainers: mocks.containers,
  getCosmosContainersReadOnly: mocks.containers,
}))
vi.mock('@/lib/securityAudit', () => ({
  logSensitiveActionSuccess: mocks.audit, logSensitiveActionFailure: mocks.audit,
}))

import {
  freezeWindowState, resolveActivityWindow, summarizeAdminActivity, toAdminActivityEntry,
  type AdminActivityEntry,
} from '@/lib/adminActivity'
import { removeChangeFreezeWindow } from '@/lib/changeFreeze'
import { GET } from '@/app/api/power-platform/admin-activity/route'
import { DELETE, POST } from '@/app/api/power-platform/admin-activity/freeze-windows/route'
import type { StoredAuditLogRecord } from '@/lib/dto/audit-log'

const TENANT = '11111111-1111-4111-8111-111111111111'
const record = (overrides: Partial<StoredAuditLogRecord> = {}): StoredAuditLogRecord => ({
  id: 'rec-1', type: 'auditRecord', tenantId: TENANT, userId: 'admin@contoso.com', createdAt: '2026-11-20T10:00:00.000Z',
  activityDateTime: '2026-11-20T10:00:00.000Z', operation: 'powerplatform.dlp.update', service: 'power-platform',
  resultStatus: 'success', userPrincipalName: 'admin@contoso.com', category: 'sensitive-action',
  raw: { targetType: 'dlp_policy', targetId: 'policy-1', method: 'PATCH', path: '/api/x', ip: '10.0.0.1', affectedCount: 3 },
  ...overrides,
})

describe('admin activity mapping', () => {
  it('extracts actor, target, request context, freeze overrides, and remaining scalar details', () => {
    const entry = toAdminActivityEntry(record({
      raw: {
        targetType: 'dlp_policy', targetId: 'policy-1', method: 'PATCH', path: '/api/x', ip: '10.0.0.1',
        changeFreezeOverride: true, changeFreezeWindowIds: 'w1, w2', affectedCount: 3, nested: { dropped: true },
      },
    }))
    expect(entry).toMatchObject({
      actor: 'admin@contoso.com', targetType: 'dlp_policy', targetId: 'policy-1', method: 'PATCH', ip: '10.0.0.1',
      freezeOverride: true, freezeWindowIds: ['w1', 'w2'], result: 'success', details: { affectedCount: 3 },
    })
    expect(entry?.details).not.toHaveProperty('nested')
    expect(entry?.details).not.toHaveProperty('ip')
  })

  it('skips records without a usable timestamp and bounds long detail text', () => {
    expect(toAdminActivityEntry(record({ activityDateTime: 'not-a-date', createdAt: 'also-bad' }))).toBeNull()
    const entry = toAdminActivityEntry(record({ raw: { note: 'x'.repeat(2000) } }))
    expect((entry?.details.note as string).length).toBe(500)
  })

  it('summarizes loaded entries', () => {
    const entries = [
      toAdminActivityEntry(record())!,
      toAdminActivityEntry(record({ id: 'rec-2', resultStatus: 'failure', userPrincipalName: 'ADMIN@contoso.com' }))!,
      toAdminActivityEntry(record({ id: 'rec-3', operation: 'other', raw: { changeFreezeOverride: 'true' } }))!,
    ] satisfies AdminActivityEntry[]
    expect(summarizeAdminActivity(entries)).toEqual({
      total: 3, failures: 1, freezeOverrides: 1, actors: 1, operations: 2,
    })
  })
})

describe('activity windows', () => {
  const now = new Date('2026-11-22T12:00:00.000Z')

  it('resolves presets relative to now', () => {
    expect(resolveActivityWindow({ range: '24h', now })).toEqual({
      ok: true, start: '2026-11-21T12:00:00.000Z', end: '2026-11-22T12:00:00.000Z',
    })
  })

  it('validates custom ranges', () => {
    expect(resolveActivityWindow({ range: 'custom', start: '2026-11-22T10:00:00Z', end: '2026-11-22T09:00:00Z' }))
      .toMatchObject({ ok: false })
    expect(resolveActivityWindow({ range: 'custom', start: '2024-01-01T00:00:00Z', end: '2026-01-01T00:00:00Z' }))
      .toMatchObject({ ok: false })
    expect(resolveActivityWindow({ range: 'custom' })).toMatchObject({ ok: false })
  })

  it('looks back from the incident time and rejects an unbounded lookback', () => {
    expect(resolveActivityWindow({ range: 'incident', incidentTime: '2026-11-22T12:00:00Z', lookbackHours: 6 })).toEqual({
      ok: true, start: '2026-11-22T06:00:00.000Z', end: '2026-11-22T12:00:00.000Z',
    })
    expect(resolveActivityWindow({ range: 'incident', incidentTime: '2026-11-22T12:00:00Z', lookbackHours: 500 }))
      .toMatchObject({ ok: false })
    expect(resolveActivityWindow({ range: 'incident' })).toMatchObject({ ok: false })
  })

  it('classifies freeze windows', () => {
    expect(freezeWindowState({ start: '2026-11-22T00:00:00Z', end: '2026-11-23T00:00:00Z' }, now)).toBe('active')
    expect(freezeWindowState({ start: '2026-11-23T00:00:00Z', end: '2026-11-24T00:00:00Z' }, now)).toBe('upcoming')
    expect(freezeWindowState({ start: '2026-11-20T00:00:00Z', end: '2026-11-21T00:00:00Z' }, now)).toBe('past')
  })
})

describe('admin activity API', () => {
  const request = (query = '') => new NextRequest(`http://localhost/api/power-platform/admin-activity${query}`)

  beforeEach(() => {
    mocks.auth.mockResolvedValue({ user: { role: 'operator' } })
    mocks.permission.mockReturnValue(null)
    mocks.cosmos.mockReturnValue(true)
    mocks.query.mockResolvedValue({ ok: true, items: [record()], continuationToken: 'next' })
  })

  it('requires a session and the audit.view permission', async () => {
    mocks.auth.mockResolvedValueOnce(null)
    expect((await GET(request())).status).toBe(401)
    mocks.permission.mockReturnValueOnce(Response.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(request())).status).toBe(403)
    expect(mocks.permission).toHaveBeenLastCalledWith(expect.anything(), 'audit.view')
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('rejects invalid filters before reading storage', async () => {
    expect((await GET(request('?range=forever'))).status).toBe(400)
    expect((await GET(request('?range=custom&start=2026-11-22T10:00:00Z'))).status).toBe(400)
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('reports unconfigured audit storage instead of an empty trail', async () => {
    mocks.cosmos.mockReturnValue(false)
    const response = await GET(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'audit_storage_unavailable' })
  })

  it('queries only sensitive-action records and returns mapped entries with the pinned window', async () => {
    const response = await GET(request('?range=7d&result=failure&actor=admin%40contoso.com'))
    expect(response.status).toBe(200)
    expect(mocks.query).toHaveBeenCalledWith(expect.objectContaining({
      category: 'sensitive-action', resultStatus: 'failure', actor: 'admin@contoso.com', limit: 50,
    }))
    const body = await response.json()
    expect(body.continuationToken).toBe('next')
    expect(body.entries[0]).toMatchObject({ operation: 'powerplatform.dlp.update', targetId: 'policy-1' })
    expect(body.window.start < body.window.end).toBe(true)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  })
})

describe('change freeze removal safety', () => {
  const item = { read: vi.fn(), delete: vi.fn() }
  beforeEach(() => {
    mocks.authorizeTenant.mockResolvedValue({ tenantId: TENANT, userId: 'admin@contoso.com' })
    mocks.cosmos.mockReturnValue(true)
    mocks.containers.mockResolvedValue({ auditContainer: { item: vi.fn(() => item) } })
    item.read.mockReset()
    item.delete.mockReset()
  })

  it('never deletes an audit record that shares the container', async () => {
    item.read.mockResolvedValue({ resource: { id: 'rec-1', type: 'auditRecord', tenantId: TENANT } })
    expect(await removeChangeFreezeWindow('rec-1')).toBe('not-found')
    expect(item.delete).not.toHaveBeenCalled()
  })

  it('does not delete another tenant\u2019s window', async () => {
    item.read.mockResolvedValue({ resource: { id: 'w1', type: 'changeFreezeWindow', tenantId: 'other' } })
    expect(await removeChangeFreezeWindow('w1')).toBe('not-found')
    expect(item.delete).not.toHaveBeenCalled()
  })

  it('deletes a declared window for the authorized tenant', async () => {
    item.read.mockResolvedValue({ resource: { id: 'w1', type: 'changeFreezeWindow', tenantId: TENANT } })
    expect(await removeChangeFreezeWindow('w1')).toBe('removed')
    expect(item.delete).toHaveBeenCalledTimes(1)
  })

  it('requires CSRF and write permission on the DELETE route before touching storage', async () => {
    mocks.auth.mockResolvedValue({ user: { role: 'operator' } })
    mocks.permission.mockReturnValue(null)
    mocks.csrf.mockReturnValue(Response.json({ error: 'CSRF' }, { status: 403 }))
    const response = await DELETE(new NextRequest(
      'http://localhost/api/power-platform/admin-activity/freeze-windows?id=w1', { method: 'DELETE' },
    ))
    expect(response.status).toBe(403)
    expect(item.read).not.toHaveBeenCalled()
  })

  it('writes and audits freeze changes under the authorized tenant, not the home tenant', async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222'
    const upsert = vi.fn()
    mocks.auth.mockResolvedValue({ user: { role: 'operator' } })
    mocks.permission.mockReturnValue(null)
    mocks.csrf.mockReturnValue(null)
    mocks.authorizeTenant.mockResolvedValue({ tenantId: OTHER, userId: 'admin@contoso.com' })
    mocks.containers.mockResolvedValue({ auditContainer: { items: { upsert }, item: vi.fn(() => item) } })

    const created = await POST(new NextRequest('http://localhost/api/power-platform/admin-activity/freeze-windows', {
      method: 'POST',
      body: JSON.stringify({ name: 'Quarter end', start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' }),
    }))
    expect(created.status).toBe(201)
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ tenantId: OTHER }))
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: OTHER, operation: 'powerplatform.changeFreeze.declare',
    }))

    item.read.mockResolvedValue({ resource: { id: 'w1', type: 'changeFreezeWindow', tenantId: OTHER } })
    const removed = await DELETE(new NextRequest(
      'http://localhost/api/power-platform/admin-activity/freeze-windows?id=w1', { method: 'DELETE' },
    ))
    expect(removed.status).toBe(200)
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: OTHER, operation: 'powerplatform.changeFreeze.remove', targetId: 'w1',
    }))
  })
})
