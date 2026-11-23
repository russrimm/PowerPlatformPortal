import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ query: vi.fn(), fetchNext: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/cosmos/cosmosClient', () => ({
  getCosmosContainers: vi.fn(),
  getCosmosContainersReadOnly: () => ({
    auditContainer: {
      items: {
        query: (...args: unknown[]) => {
          mocks.query(...args)
          return { fetchNext: mocks.fetchNext }
        },
      },
    },
  }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  requireAuthorizedTenant: vi.fn(),
  resolveRegisteredTenantId: async (tenantId: string) => tenantId,
}))

import { queryAuditLogsForScheduledJob } from '@/lib/dal/auditLogs'

const TENANT = '11111111-1111-4111-8111-111111111111'

describe('audit log queries', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.fetchNext.mockResolvedValue({ resources: [], continuationToken: 'more' })
  })

  it('pages with a continuation token instead of capping the whole query', async () => {
    const result = await queryAuditLogsForScheduledJob(TENANT, {
      category: 'sensitive-action', resultStatus: 'failure', limit: 50, continuationToken: 'prior-page',
    })
    expect(result).toMatchObject({ ok: true, continuationToken: 'more' })

    const [spec, options] = mocks.query.mock.calls[0] as [
      { query: string; parameters: Array<{ name: string; value: unknown }> },
      { maxItemCount: number; continuationToken?: string; partitionKey: string },
    ]
    expect(spec.query).not.toMatch(/\bTOP\b/i)
    expect(spec.query).toContain('c.category = @category')
    expect(spec.query).toContain('c.resultStatus = @resultStatus')
    expect(spec.parameters).toEqual(expect.arrayContaining([
      { name: '@category', value: 'sensitive-action' },
      { name: '@resultStatus', value: 'failure' },
      { name: '@tenantId', value: TENANT },
    ]))
    expect(options).toMatchObject({ maxItemCount: 50, continuationToken: 'prior-page', partitionKey: TENANT })
  })
})
