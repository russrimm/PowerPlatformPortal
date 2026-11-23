import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/lib/copilotStudioAppInsights', () => ({
  getCopilotStudioEnvInfo: async () => ({ pvaHost: 'gateway.example.test', tenantId: 'test-tenant' }),
  getCopilotStudioPvaToken: async () => 'test-delegated-token',
}))
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }))
import { getAgentCreditConsumption } from '@/lib/power-platform/copilotAgentBillingSummary'

const window = { startTime: '2026-11-01T00:00:00Z', endTime: '2026-11-15T00:00:00Z' }
describe('directional agent credit analytics', () => {
  afterEach(() => vi.unstubAllGlobals())
  it.each([{ messages: { overTime: { data: [{ timestamp: '2026-11-01', value: null }] } } },
    { messages: { breakdownByFeature: { data: [{ label: 'Answers', count: 'unknown' }] } } }, {}])(
    'does not fabricate zero quantities or a valid empty report from malformed data: %j', async body => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)))
      await expect(getAgentCreditConsumption('env-1', 'agent-1', window)).rejects.toMatchObject({ status: 502 })
    },
  )
  it('preserves absent total and series as unreported, not consumed zero', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ messages: {} })))
    expect(await getAgentCreditConsumption('env-1', 'agent-1', window)).toMatchObject({
      totalCredits: null, overTime: [], breakdownByFeature: [],
    })
  })
})
