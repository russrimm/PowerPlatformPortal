import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ save: vi.fn(), warn: vi.fn(), info: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { warn: mocks.warn, info: mocks.info, error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/dal/auditLogs', () => ({ saveAuditLogBatchForActor: mocks.save }))
vi.mock('@/lib/changeFreeze', () => ({ getChangeFreezeAuditDetails: async () => ({}) }))
vi.mock('@/lib/dal/authorized-tenant', () => ({ resolveRegisteredTenantId: async (tenantId: string) => tenantId }))
vi.mock('@/lib/dal/session', () => ({ verifySession: async () => ({ user: { email: 'admin@example.test' } }) }))

import { logSensitiveAction } from '@/lib/securityAudit'
import { _resetStorageStateForTests, getObservedStates } from '@/lib/storageHealth/stateTracker'

const input = {
  session: { user: { email: 'admin@example.test', tenantId: '11111111-1111-4111-8111-111111111111' } },
  operation: 'test.operation',
  service: 'power-platform',
  resultStatus: 'success',
} as never

beforeEach(() => {
  mocks.save.mockReset()
  mocks.warn.mockClear()
  mocks.info.mockClear()
  _resetStorageStateForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('audit persistence failures are visible', () => {
  it('records a failed write once with a safe reason while the originating request still succeeds', async () => {
    mocks.save.mockRejectedValue(Object.assign(new Error('Request blocked: principal 99999999-9999-4999-8999-999999999999 lacks readMetadata on myaccount.documents.azure.com'), { code: 403 }))
    for (let i = 0; i < 10; i += 1) await expect(logSensitiveAction(input)).resolves.toBeUndefined()

    expect(getObservedStates()).toEqual([expect.objectContaining({ component: 'audit', failing: true, lastFailureReason: 'forbidden' })])
    const lines = mocks.warn.mock.calls.map(call => String(call[0])).filter(line => line.includes('[Storage]'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain('myaccount')
    expect(lines[0]).not.toContain('99999999')
  })

  it('records recovery when a later write succeeds', async () => {
    mocks.save.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))
    await logSensitiveAction(input)
    mocks.save.mockResolvedValue({ ok: true, saved: 1, failed: 0 })
    await logSensitiveAction(input)
    expect(getObservedStates()[0]).toMatchObject({ component: 'audit', failing: false, lastFailureReason: 'connect_failed' })
  })

  it('treats a bulk write that reports failures as a failed write', async () => {
    mocks.save.mockResolvedValue({ ok: true, saved: 0, failed: 1 })
    await logSensitiveAction(input)
    expect(getObservedStates()[0]).toMatchObject({ component: 'audit', failing: true })
  })

  it('does not count a deliberately filtered record as a failure', async () => {
    mocks.save.mockResolvedValue({ ok: true, saved: 0, failed: 0, filtered: 1 })
    await logSensitiveAction(input)
    expect(getObservedStates()).toEqual([])
  })
})
