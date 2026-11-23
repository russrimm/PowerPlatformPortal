import { gzipSync } from 'node:zlib'
import { createServer } from 'node:http'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), permission: vi.fn(), csrf: vi.fn(), authorize: vi.fn(), token: vi.fn(), account: vi.fn(), audit: vi.fn(),
  saveImport: vi.fn(), legacyTenant: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.auth, requirePermission: mocks.permission, requireCsrf: mocks.csrf,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorize, TenantAccessError: class extends Error {},
}))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.account }))
vi.mock('@/lib/graphClient', () => ({ getPowerPlatformTokenForUser: mocks.token }))
vi.mock('@/lib/securityAudit', () => ({
  logSensitiveActionSuccess: mocks.audit, logSensitiveActionFailure: mocks.audit,
}))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/graphFetch', () => ({ fetchWithRetry: (url: string, init: RequestInit) => fetch(url, init) }))
vi.mock('@/lib/power-platform/payg-guardrails/store', () => ({
  saveCreditImport: mocks.saveImport, resolveGuardrailTenantId: mocks.legacyTenant, getCreditImport: vi.fn(),
}))
vi.mock('@/lib/power-platform/payg-guardrails/addonGuard', () => ({ requireAddonInstalled: async () => null }))

import { GET, POST } from '@/app/api/power-platform/copilot-studio/licensing-reports/route'
import { POST as importCredits } from '@/app/api/power-platform/licensing/payg-guardrails/credit-import/route'
import { previewLicensingReport } from '@/lib/copilot-studio/licensingReports.server'

const TENANT = '11111111-1111-4111-8111-111111111111'
const FILE = 'https://api.powerplatform.com/copilotstudio/licensing/reports/FeatureDetailsPerResource/files/usage.json.gz?api-version=2024-10-01'
const OPERATION = FILE.replace('/files/usage.json.gz', '/operations/job-1')
const getRequest = (action = 'download') => new NextRequest(`http://localhost/api/power-platform/copilot-studio/licensing-reports?${new URLSearchParams({
  action, tenant: TENANT, fileUrl: FILE,
})}`)

describe('credit report HTTP entry point', () => {
  beforeEach(() => {
    mocks.auth.mockResolvedValue({ user: { role: 'admin' } })
    mocks.permission.mockReturnValue(null)
    mocks.csrf.mockReturnValue(null)
    mocks.authorize.mockResolvedValue({ tenantId: TENANT })
    mocks.account.mockResolvedValue(TENANT)
    mocks.token.mockResolvedValue('test-delegated-token')
    mocks.audit.mockResolvedValue(undefined)
    mocks.legacyTenant.mockResolvedValue('22222222-2222-4222-8222-222222222222')
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

  it('streams decoded gzip-transfer JSON with the correct file extension and no stale encoding header', async () => {
    const text = '[{"BilledCredits":600,"NonBilledCredits":0}]'
    vi.stubGlobal('fetch', vi.fn(async () => new Response(text, {
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
    })))
    const response = await GET(getRequest())
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="usage.json"')
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('Content-Encoding')).toBeNull()
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.text()).toBe(text)
  })

  it('streams raw gzip archives unchanged', async () => {
    const bytes = gzipSync('[]')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, { headers: { 'Content-Type': 'application/gzip' } })))
    const response = await GET(getRequest())
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="usage.json.gz"')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
  })

  it('requires portal authorization and CSRF before generating a report', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    mocks.csrf.mockReturnValue(Response.json({ error: 'Forbidden' }, { status: 403 }))
    const response = await POST(new NextRequest('http://localhost/api/power-platform/copilot-studio/licensing-reports', {
      method: 'POST', body: JSON.stringify({ startDate: '2026-11-01', endDate: '2026-11-14' }),
    }))
    expect(response.status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('retains accepted operations even if the follow-up audit fails', async () => {
    mocks.audit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Private audit error'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, {
      status: 202, headers: { Location: OPERATION, 'Retry-After': '300' },
    })))
    const response = await POST(new NextRequest(`http://localhost/api/power-platform/copilot-studio/licensing-reports?tenant=${TENANT}`, {
      method: 'POST', body: JSON.stringify({ reportName: 'FeatureDetailsPerResource', startDate: '2026-11-01', endDate: '2026-11-14' }),
    }))
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({ status: 'Running', operationUrl: OPERATION, auditWarning: true })
  })

  it('rejects unauthenticated downloads before fetching tenant data', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    mocks.auth.mockResolvedValue(null)
    expect((await GET(getRequest())).status).toBe(401)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('previews and downloads an actual HTTP gzip transfer without double decompression', async () => {
    const payload = '[{"ResourceID":"agent-1","BilledCredits":12.50,"NonBilledCredits":0.25}]'
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
      response.end(gzipSync(payload))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Local test server did not bind')
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => realFetch(`http://127.0.0.1:${address.port}/report`, init))
    try {
      const preview = await previewLicensingReport(FILE, TENANT, 'Summary')
      expect(preview.rows[0][preview.headers.indexOf('BilledCredits')]).toBe('12.50')
      const download = await GET(getRequest())
      expect(download.status).toBe(200)
      expect(download.headers.get('content-encoding')).toBeNull()
      expect(download.headers.get('content-disposition')).toContain('usage.json')
      expect(await download.text()).toBe(payload)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  })

  it('persists an import only in the explicitly authorized tenant, without old-tenant fallback', async () => {
    const form = new FormData()
    form.append('file', new File(['EnvironmentID,ResourceID,BilledCredits,NonBilledCredits\nenv-1,agent-1,12.5,0\n'], 'usage.csv'))
    form.append('periodStart', '2026-11-01')
    form.append('periodEnd', '2026-11-14')
    const response = await importCredits(new NextRequest('http://localhost/api/power-platform/licensing/payg-guardrails/credit-import', {
      method: 'POST', body: form,
    }))
    expect(response.status).toBe(200)
    expect(mocks.authorize).toHaveBeenCalledWith('portal.write')
    expect(mocks.saveImport.mock.calls[0][0]).toMatchObject({ tenantId: TENANT, periodStart: '2026-11-01', periodEnd: '2026-11-14' })
    expect(mocks.legacyTenant).not.toHaveBeenCalled()
  })
})
