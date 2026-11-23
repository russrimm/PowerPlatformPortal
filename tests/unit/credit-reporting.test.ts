import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), account: vi.fn(), token: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorize,
  TenantAccessError: class extends Error { constructor(message: string, readonly status: number) { super(message) } },
}))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.account }))
vi.mock('@/lib/graphClient', () => ({ getPowerPlatformTokenForUser: mocks.token }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/graphFetch', () => ({
  fetchWithRetry: (url: string, init: RequestInit) => fetch(url, init),
  parseRetryAfter: (value: string | null) => value && /^\d+$/.test(value) ? Number(value) * 1000 : null,
}))

import {
  authorizeReportTenant, downloadLicensingReport, parseLicensingReportCsv, pollLicensingReport,
  previewLicensingReport, submitLicensingReport, validateReportUrl,
} from '@/lib/copilot-studio/licensingReports.server'
import { LicensingReportRequestSchema } from '@/lib/copilot-studio/licensingReportContracts'
import { buildCreditChartModel, buildFeatureCreditSummary } from '@/lib/copilot-studio/licensingReportChart'

const TENANT = '11111111-1111-4111-8111-111111111111'
const BASE = 'https://api.powerplatform.com/copilotstudio/licensing/reports'
const featureOperation = `${BASE}/FeatureDetailsPerResource/operations/job-1?api-version=2024-10-01`
const featureFile = `${BASE}/FeatureDetailsPerResource/files/usage.json.gz?api-version=2024-10-01`
const billingFile = `${BASE}/BillingDetailsPerEnvironment/files/billing.csv.gz?api-version=2024-10-01`
const range = { startDate: '2026-11-01', endDate: '2026-11-14', granularity: 'Summary' as const }
const billingCsv = 'TenantID,EnvironmentID,EnvironmentName,EntitlementID,BillingPolicyId,CapacityPackCreditsConsumed,PayGoConsumedQuantity\r\n' +
  `${TENANT},env-1,"Support, West",MCSMessages,policy-1,12.50,3.25\r\n`

describe('documented Copilot Credit reports', () => {
  beforeEach(() => {
    mocks.authorize.mockResolvedValue({ tenantId: TENANT })
    mocks.account.mockResolvedValue(TENANT)
    mocks.token.mockResolvedValue('test-delegated-token')
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

  it('submits either documented report without leaking the report name into its body', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, {
      status: 202, headers: { Location: featureOperation, 'Retry-After': '300' },
    }))
    vi.stubGlobal('fetch', fetcher)
    const input = LicensingReportRequestSchema.parse({ ...range, reportName: 'FeatureDetailsPerResource', format: 'json' })
    const result = await submitLicensingReport(input, TENANT)
    expect(fetcher.mock.calls[0]).toMatchObject([
      `${BASE}/FeatureDetailsPerResource?api-version=2024-10-01`,
      { method: 'POST', body: JSON.stringify({ ...range, format: 'json' }), redirect: 'error' },
    ])
    expect(result).toMatchObject({ status: 'Running', operationUrl: featureOperation, retryAfterSeconds: 300 })
  })

  it('uses the latest running-body Retry-After, not HTTP 200 as completion', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'Running' }, { headers: { 'Retry-After': '47' } })))
    expect(await pollLicensingReport(featureOperation, TENANT)).toMatchObject({
      status: 'Running', operationUrl: featureOperation, retryAfterSeconds: 47,
    })
  })

  it.each([null, 'bad', '0', '-1', 'Fri, 20 Nov 2026 20:00:00 GMT'])(
    'preserves an accepted operation and pauses polling on invalid Retry-After %s', async retry => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 202, headers: {
        Location: featureOperation, ...(retry === null ? {} : { 'Retry-After': retry }),
      } })))
      const input = LicensingReportRequestSchema.parse({ ...range, reportName: 'FeatureDetailsPerResource' })
      expect(await submitLicensingReport(input, TENANT)).toMatchObject({
        status: 'Running', operationUrl: featureOperation, retryAfterSeconds: null, pollingWarning: true,
      })
    },
  )

  it('accepts a successful JSON file only when the returned Location matches its report and file name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'Succeeded', fileName: 'usage.json.gz' }, {
      headers: { Location: featureFile },
    })))
    expect(await pollLicensingReport(featureOperation, TENANT)).toMatchObject({
      status: 'Succeeded', fileUrl: featureFile, fileName: 'usage.json.gz',
    })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'Succeeded', fileName: 'billing.csv.gz' }, {
      headers: { Location: billingFile },
    })))
    await expect(pollLicensingReport(featureOperation, TENANT)).rejects.toMatchObject({ status: 502 })
  })

  it.each(['Succeeded', 'InProgress', 'Queued'])('rejects incomplete or unknown status %s', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status })))
    await expect(pollLicensingReport(featureOperation, TENANT)).rejects.toMatchObject({ status: 502 })
  })

  it('stops on Failed without exposing provider text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'Failed', error: 'Private diagnostic' })))
    const result = await pollLicensingReport(featureOperation, TENANT)
    expect(result.status).toBe('Failed')
    expect(JSON.stringify(result)).not.toContain('Private diagnostic')
  })

  it('does not resubmit rejected 429 requests or invent a missing retry interval', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } }))
    vi.stubGlobal('fetch', fetcher)
    const input = LicensingReportRequestSchema.parse(range)
    await expect(submitLicensingReport(input, TENANT)).rejects.toMatchObject({ status: 429, retryAfterSeconds: 600 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 429 })))
    await expect(submitLicensingReport(input, TENANT)).rejects.toMatchObject({ status: 429, retryAfterSeconds: undefined })
  })

  it('rejects foreign hosts, traversal, duplicate versions and unrecognized report paths', () => {
    for (const url of [
      featureFile.replace('api.powerplatform.com', 'example.test'),
      featureFile.replace('FeatureDetailsPerResource', 'OtherReport'),
      featureFile.replace('usage.json.gz', '..%2fusage.json.gz'),
      `${featureFile}&api-version=2024-10-01`,
    ]) expect(() => validateReportUrl(url, 'files')).toThrow()
  })

  it('does not acquire a token for an unauthorized selected organization', async () => {
    mocks.account.mockResolvedValue('22222222-2222-4222-8222-222222222222')
    await expect(authorizeReportTenant(TENANT)).rejects.toMatchObject({ status: 403 })
    expect(mocks.token).not.toHaveBeenCalled()
  })

  it('reads current billing CSV columns and charts only reported consumption', () => {
    const preview = parseLicensingReportCsv(billingCsv, TENANT, 'Summary')
    const model = buildCreditChartModel(preview, 'Summary', range)
    expect(model?.totals).toEqual({ prepaid: 12.5, payg: 3.25, total: 15.75 })
    expect(model?.environments[0]).toMatchObject({ id: 'env-1', label: 'Support, West' })
    expect(model?.daily).toEqual([])
  })

  it('keeps header-only reports valid without inventing zero charts', () => {
    const preview = parseLicensingReportCsv(billingCsv.split('\r\n')[0] + '\r\n', TENANT, 'Summary')
    expect(preview.rows).toEqual([])
    expect(buildCreditChartModel(preview, 'Summary')).toBeNull()
  })

  it('rejects missing or malformed numeric values and foreign tenant rows', () => {
    for (const csv of [
      billingCsv.replace('12.50', ''),
      billingCsv.replace('12.50', 'invalid'),
      billingCsv.replace(TENANT, '22222222-2222-4222-8222-222222222222'),
      billingCsv.replace('CapacityPackCreditsConsumed', 'capacityPackCreditsConsumed'),
    ]) expect(() => parseLicensingReportCsv(csv, TENANT, 'Summary')).toThrow()
  })

  it('previews fetch-decoded gzip JSON without decompressing it a second time', async () => {
    const rows = [{ EnvironmentID: 'env-1', ResourceID: 'agent-1', ResourceName: null, Feature: 'Answers',
      BilledCredits: 600, NonBilledCredits: 25.5 }]
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(rows, { headers: { 'Content-Encoding': 'gzip' } })))
    const preview = await previewLicensingReport(featureFile, TENANT, 'Summary')
    expect(preview.headers).toContain('ResourceID')
    expect(preview.rows[0][preview.headers.indexOf('BilledCredits')]).toBe('600')
    expect(preview.rows[0][preview.headers.indexOf('ResourceName')]).toBe('')
  })

  it('previews legacy gzip CSV archives while keeping their raw download bytes', async () => {
    const bytes = gzipSync(billingCsv)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, { headers: { 'Content-Type': 'application/gzip' } })))
    expect((await previewLicensingReport(billingFile, TENANT, 'Summary')).rows[0][2]).toBe('Support, West')
    const download = await downloadLicensingReport(billingFile, TENANT)
    expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes)
  })

  it.each([{ rows: [] }, { rows: [{ BilledCredits: 1, NonBilledCredits: null }] },
    { rows: [{ BilledCredits: '1', NonBilledCredits: 2 }] }])(
    'accepts empty JSON but fails on absent or nonnumeric credit values: $rows', async ({ rows }) => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(rows)))
      if (rows.length === 0) expect((await previewLicensingReport(featureFile, TENANT, 'Summary')).rows).toEqual([])
      else await expect(previewLicensingReport(featureFile, TENANT, 'Summary')).rejects.toMatchObject({ status: 502 })
    },
  )

  it('applies the tutorial threshold per feature row, not cumulative agent totals', () => {
    const summary = buildFeatureCreditSummary({
      headers: ['EnvironmentID', 'ResourceID', 'BilledCredits', 'NonBilledCredits'],
      rows: [['env-1', 'agent-1', '600', '0'], ['env-1', 'agent-1', '600', '0'],
        ['env-2', 'agent-2', '1000', '0.01']],
    }, 1000)
    expect(summary).toMatchObject({ billed: 2200, nonBilled: 0.01, total: 2200.01, highUsageRows: [2], resourceCount: 2 })
  })

  it('preserves decimal report text in JSON instead of rounding it through binary floating point', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[{"BilledCredits":9007199254740993.12,"NonBilledCredits":0.00}]', {
      headers: { 'Content-Type': 'application/json' },
    })))
    const preview = await previewLicensingReport(featureFile, TENANT, 'Summary')
    expect(preview.rows[0][preview.headers.indexOf('BilledCredits')]).toBe('9007199254740993.12')
    expect(preview.rows[0][preview.headers.indexOf('NonBilledCredits')]).toBe('0.00')
    expect(buildFeatureCreditSummary(preview)).toBeNull()
  })

  it('rejects unsafe billing sums rather than displaying rounded invented totals', () => {
    expect(buildCreditChartModel({ headers: ['CapacityPackCreditsConsumed', 'PayGoConsumedQuantity'],
      rows: [['9007199254740993.12', '0.00']] }, 'Summary')).toBeNull()
  })

  it('accepts daily UTC timestamps and does not sum daily allocation', () => {
    const preview = parseLicensingReportCsv(
      'BilledDate,EnvironmentID,AllocatedCapacityPackCredits,CapacityPackCreditsConsumed,PayGoConsumedQuantity\n' +
      '2026-11-01T00:00:00Z,env-1,100,12.50,3.25\n', TENANT, 'Daily')
    expect(buildCreditChartModel(preview, 'Daily')?.daily).toEqual([{
      date: '2026-11-01', prepaid: 12.5, payg: 3.25, total: 15.75,
    }])
  })
})
