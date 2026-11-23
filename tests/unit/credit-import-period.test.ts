import { afterEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ creditImport: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/power-platform/payg-guardrails/store', () => ({
  getCreditImport: mocks.creditImport, getGuardrailOrThrow: vi.fn(), listGuardrailsOrThrow: vi.fn(), recordEvaluation: vi.fn(),
}))
vi.mock('@/lib/power-platform/payg-guardrails/spend', () => ({
  getMonthToDateAzureCost: vi.fn(), currentMonthStart: () => '2026-11-01',
}))
import { evaluateGuardrail, isCreditImportStale } from '@/lib/power-platform/payg-guardrails/evaluate'
import { CreditImportMetadataSchema } from '@/lib/schemas/payg-guardrails'

describe('credit import coverage', () => {
  afterEach(() => vi.unstubAllGlobals())
  it.each([{}, { periodStart: '2026-11-31', periodEnd: '2026-12-01' },
    { periodStart: '2026-11-15', periodEnd: '2026-11-01' }])('requires a known valid reporting period: %j', input => {
    expect(CreditImportMetadataSchema.safeParse(input).success).toBe(false)
  })
  it('does not mistake a new upload timestamp for current-month consumption', () => {
    expect(isCreditImportStale({ importedAt: '2026-11-20T00:00:00Z' }, new Date('2026-11-20'))).toBe(true)
  })
  it('does not apply a cross-month report total to the current-month budget', () => {
    expect(isCreditImportStale({
      importedAt: '2026-11-20T00:00:00Z', periodStart: '2026-10-30', periodEnd: '2026-11-14',
    }, new Date('2026-11-20'))).toBe(true)
  })
  it('does not present unmatched environment coverage as a complete zero or available cap', async () => {
    mocks.creditImport.mockResolvedValue({
      importedAt: '2026-11-20T00:00:00Z', periodStart: '2026-11-01', periodEnd: '2026-11-19', environments: [],
    })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ value: [{ environmentId: 'env-1' }] })))
    const result = await evaluateGuardrail({
      tenantId: 'test-tenant', policyId: 'policy-1', enabled: true, creditBudget: 100,
      thresholdPercent: 80, action: 'alertOnly', createdAt: '2026-11-01', updatedAt: '2026-11-01',
      environmentCaps: [{ environmentId: 'env-1', maxCopilotCredits: 100 }],
    }, { tenantId: 'test-tenant', tokens: { azure: null, powerPlatform: 'test-token' },
      dryRun: true, trigger: 'manual', now: new Date('2026-11-20') })
    expect(result.policySignals.find(signal => signal.signal === 'copilotCredits')).toMatchObject({
      observed: null, breached: false, unavailableReason: expect.any(String),
    })
    expect(result.capReadings?.[0]).toMatchObject({ creditObserved: null, creditAvailable: false })
  })
})
