import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  drift: vi.fn(), review: vi.fn(), activity: vi.fn(), audit: vi.fn(), tenant: vi.fn(), listTenants: vi.fn(),
  auth: vi.fn(), permission: vi.fn(), csrf: vi.fn(), authorize: vi.fn(), runAlerts: vi.fn(),
  db: new Map<string, Record<string, unknown>>(), etag: { n: 0 },
}))
vi.mock('server-only', () => ({}))

const container = {
  item: (id: string) => ({
    read: async () => ({ resource: mocks.db.get(id) }),
    replace: async (doc: Record<string, unknown>, options: { accessCondition: { condition: string } }) => {
      const current = mocks.db.get(id)
      if (!current || current._etag !== options.accessCondition.condition) throw Object.assign(new Error('etag'), { code: 412 })
      const etag = String(++mocks.etag.n)
      mocks.db.set(id, { ...doc, _etag: etag })
      return { etag }
    },
  }),
  items: {
    create: async (doc: Record<string, unknown> & { id: string }) => {
      if (mocks.db.has(doc.id)) throw Object.assign(new Error('exists'), { code: 409 })
      const etag = String(++mocks.etag.n)
      mocks.db.set(doc.id, { ...doc, _etag: etag })
      return { etag }
    },
    upsert: async (doc: Record<string, unknown> & { id: string }) => {
      mocks.db.set(doc.id, { ...doc, _etag: String(++mocks.etag.n) })
      return {}
    },
  },
}
vi.mock('@/lib/cosmos/cosmosClient', () => ({
  isCosmosConfigured: () => true,
  getDriftSnapshotsContainer: async () => container,
  getDriftSnapshotsContainerReadOnly: () => container,
}))
vi.mock('@/lib/power-platform/posture.server', () => ({
  loadDriftPosture: mocks.drift, loadReviewPosture: mocks.review, loadActivityPosture: mocks.activity,
}))
vi.mock('@/lib/dal/auditLogs', () => ({ queryAuditLogsForScheduledJob: vi.fn() }))
vi.mock('@/lib/securityAudit', () => ({ logSensitiveAction: mocks.audit }))
vi.mock('@/lib/tenants/registry', () => ({
  getTenant: mocks.tenant, listTenants: mocks.listTenants, getHomeTenantId: () => TENANT,
}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.auth, requirePermission: mocks.permission, requireCsrf: mocks.csrf,
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorize,
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number) { super(message) }
  },
}))

import {
  evaluateAlerts, markNotified, normalizeAlertConfig, preserveUnreadAlerts, restoreNotified,
  selectAlertItems, validateWebhookUrl, buildGenericPayload, buildTeamsPayload,
  type AlertStateEntry,
} from '@/lib/power-platform/alerts'
import { readAlertState, resolveAlertChannel, runAlerts, saveAlertConfig } from '@/lib/power-platform/alerts.server'
import type { AttentionItem } from '@/lib/power-platform/posture'
import { POST as runRoute, GET as runGet } from '@/app/api/power-platform/alerts/run/route'

const TENANT = '11111111-1111-4111-8111-111111111111'
const WEBHOOK = 'https://prod-12.westus.logic.azure.com/workflows/secret-token'
const now = new Date('2026-11-22T12:00:00.000Z')

const item = (id: string, level: AttentionItem['level'] = 'warning'): AttentionItem => ({
  id, level, message: `${id} message`, href: `/power-platform/${id}`, linkLabel: 'View',
})

describe('alert evaluation', () => {
  it('notifies a new alert once, then stays quiet until the reminder interval', () => {
    const first = evaluateAlerts([item('review-pending')], {}, 24, now)
    expect(first.toNotify.map(d => [d.item.id, d.kind])).toEqual([['review-pending', 'new']])

    const notified = markNotified(first.entries, ['review-pending'], now)
    const quiet = evaluateAlerts([item('review-pending')], notified, 24, new Date(now.getTime() + 23 * 3_600_000))
    expect(quiet.toNotify).toEqual([])
    expect(quiet.decisions[0].kind).toBe('active')

    const due = evaluateAlerts([item('review-pending')], notified, 24, new Date(now.getTime() + 24 * 3_600_000))
    expect(due.toNotify[0].kind).toBe('reminder')
  })

  it('forgets a cleared alert so it notifies as new if it returns', () => {
    const entries: Record<string, AlertStateEntry> = {
      'review-pending': { firstRaisedAt: now.toISOString(), lastNotifiedAt: now.toISOString() },
    }
    const cleared = evaluateAlerts([], entries, 24, now)
    expect(cleared.resolved).toEqual(['review-pending'])
    expect(cleared.entries).toEqual({})
    expect(evaluateAlerts([item('review-pending')], cleared.entries, 24, now).toNotify[0].kind).toBe('new')
  })

  it('restores notified times after a failed delivery so the alert retries', () => {
    const previous: Record<string, AlertStateEntry> = {}
    const evaluation = evaluateAlerts([item('review-pending')], previous, 24, now)
    const claimed = markNotified(evaluation.entries, ['review-pending'], now)
    const restored = restoreNotified(claimed, previous, ['review-pending'])
    expect(evaluateAlerts([item('review-pending')], restored, 24, now).toNotify[0].kind).toBe('new')
  })

  it('keeps alerts whose source could not be read instead of treating them as cleared', () => {
    const previous: Record<string, AlertStateEntry> = {
      'drift-high': { firstRaisedAt: now.toISOString(), lastNotifiedAt: now.toISOString() },
      'review-pending': { firstRaisedAt: now.toISOString(), lastNotifiedAt: now.toISOString() },
    }
    const kept = preserveUnreadAlerts({}, previous, new Set(['drift']))
    expect(Object.keys(kept)).toEqual(['drift-high'])
  })

  it('limits alerts to the allowed ids and the minimum severity', () => {
    const items = [
      item('drift-high', 'critical'), item('review-pending', 'warning'), item('drift-baseline', 'info'),
      item('freeze-abc', 'info'), item('capacity-over', 'critical'),
    ]
    expect(selectAlertItems(items, 'warning').map(i => i.id)).toEqual(['drift-high', 'review-pending'])
    expect(selectAlertItems(items, 'info').map(i => i.id)).toEqual(['drift-high', 'review-pending', 'drift-baseline'])
  })

  it('coerces invalid settings to safe defaults', () => {
    expect(normalizeAlertConfig({ enabled: 'yes', minLevel: 'loud', reminderHours: 9999 })).toMatchObject({
      enabled: false, minLevel: 'warning', reminderHours: 24,
    })
    expect(normalizeAlertConfig({ enabled: true, minLevel: 'critical', reminderHours: 6 })).toMatchObject({
      enabled: true, minLevel: 'critical', reminderHours: 6,
    })
  })
})

describe('webhook destination validation', () => {
  it('accepts known hosts over HTTPS and any host that is explicitly allowed', () => {
    expect(validateWebhookUrl(WEBHOOK).ok).toBe(true)
    expect(validateWebhookUrl('https://contoso.webhook.office.com/webhookb2/x').ok).toBe(true)
    expect(validateWebhookUrl('https://alerts.contoso.com/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://alerts.contoso.com/hook', ['contoso.com']).ok).toBe(true)
  })

  it('rejects insecure, credentialed, internal, and look-alike destinations', () => {
    for (const url of [
      'http://prod.logic.azure.com/x',
      'https://user:pass@prod.logic.azure.com/x',
      'https://169.254.169.254/latest',
      'https://[::1]/x',
      'https://localhost/x',
      'https://evil-logic.azure.com.attacker.net/x',
      'https://notlogic.azure.com/x',
      'https://prod.logic.azure.com:8443/x',
      'not a url',
    ]) expect(validateWebhookUrl(url).ok, url).toBe(false)
  })
})

describe('notification payloads', () => {
  const decisions = [{ item: item('review-pending'), kind: 'new' as const }]
  const input = { kind: 'alert' as const, tenantId: TENANT, decisions, portalOrigin: 'https://portal.contoso.com', now }

  it('builds a Teams card and generic JSON with links and fixed text only', () => {
    const teams = JSON.stringify(buildTeamsPayload(input))
    expect(teams).toContain('application/vnd.microsoft.card.adaptive')
    expect(teams).toContain('https://portal.contoso.com/power-platform/governance/alerts')
    const generic = buildGenericPayload(input)
    expect(generic.items[0]).toMatchObject({ id: 'review-pending', status: 'new', url: 'https://portal.contoso.com/power-platform/review-pending' })
    expect(generic.text).toContain('[Warning] review-pending message')
  })

  it('omits links when the portal origin is unknown', () => {
    expect(buildGenericPayload({ ...input, portalOrigin: null }).url).toBeNull()
    expect(JSON.stringify(buildTeamsPayload({ ...input, portalOrigin: null }))).not.toContain('Action.OpenUrl')
  })
})

describe('scheduled alert run', () => {
  const fetcher = vi.fn()
  const okTile = { status: 'ok' as const }
  const signals = (overrides: { drift?: object; review?: object; activity?: object } = {}) => {
    mocks.drift.mockResolvedValue({ ...okTile, hasBaseline: true, capturedAt: now.toISOString(), findings: 3, high: 2, medium: 1, ...overrides.drift })
    mocks.review.mockResolvedValue({ ...okTile, pending: 0, ...overrides.review })
    mocks.activity.mockResolvedValue({ ...okTile, actions: 0, capped: false, failures: 0, freezeOverrides: 0, activeFreezes: [], ...overrides.activity })
  }
  const enable = () => saveAlertConfig(TENANT, normalizeAlertConfig({ enabled: true, minLevel: 'warning', reminderHours: 24 }))
  const run = () => runAlerts({ tenantId: TENANT, trigger: 'scheduled', actorId: 'system:scheduled-alerts', now })

  beforeEach(() => {
    mocks.db.clear()
    vi.clearAllMocks()
    vi.stubEnv('PORTAL360_ALERT_WEBHOOK_URL', WEBHOOK)
    vi.stubEnv('AUTH_URL', 'https://portal.contoso.com')
    mocks.tenant.mockResolvedValue({ tenantId: TENANT, displayName: 'Contoso' })
    mocks.audit.mockResolvedValue(undefined)
    fetcher.mockResolvedValue(new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', fetcher)
    signals()
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

  it('is inert for a tenant that has not enabled alerts', async () => {
    const result = await run()
    expect(result).toMatchObject({ status: 'skipped', reason: 'disabled' })
    expect(mocks.drift).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not notify when no webhook is configured', async () => {
    await enable()
    vi.stubEnv('PORTAL360_ALERT_WEBHOOK_URL', '')
    expect(await run()).toMatchObject({ status: 'skipped', reason: 'channel_not_configured' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('sends one notification for new alerts, then none on the next run', async () => {
    await enable()
    const first = await run()
    expect(first).toMatchObject({ status: 'sent', notified: 1 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0] as [URL, RequestInit]
    expect(url.hostname).toBe('prod-12.westus.logic.azure.com')
    expect(init.redirect).toBe('error')
    expect(String(init.body)).toContain('high-severity changes')
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'powerplatform.alerts.notify', actorId: 'system:scheduled-alerts', tenantId: TENANT,
    }))

    expect(await run()).toMatchObject({ status: 'nothing-to-send', active: 1, notified: 0 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('retries on the next run when delivery fails', async () => {
    await enable()
    fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }))
    expect(await run()).toMatchObject({ status: 'failed', reason: 'delivery_failed', statusCode: 500 })
    expect((await readAlertState(TENANT)).state.entries['drift-high'].lastNotifiedAt).toBeNull()
    expect(await run()).toMatchObject({ status: 'sent', notified: 1 })
  })

  it('backs off when another run claimed the notification first', async () => {
    await enable()
    await run()
    const stored = mocks.db.get(`alert-state|${TENANT}`)!
    mocks.db.set(stored.id as string, { ...stored, _etag: 'changed-elsewhere' })
    // A stale reader sees the old etag, so its claim must lose.
    const original = container.item
    container.item = (id: string) => {
      const real = original(id)
      if (!id.startsWith('alert-state|')) return real
      return { ...real, read: async () => ({ resource: { ...stored, entries: {}, _etag: 'stale' } }) }
    }
    try {
      expect(await run()).toMatchObject({ status: 'skipped', reason: 'concurrent_run' })
    } finally {
      container.item = original
    }
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('releases its claim even when another run changes the state during a failed delivery', async () => {
    await enable()
    fetcher.mockImplementationOnce(async () => {
      // A concurrent run rewrites the state while the notification is in flight.
      const stored = mocks.db.get(`alert-state|${TENANT}`)!
      mocks.db.set(stored.id as string, { ...stored, _etag: 'bumped-by-another-run' })
      return new Response(null, { status: 500 })
    })
    expect(await run()).toMatchObject({ status: 'failed', reason: 'delivery_failed' })
    expect((await readAlertState(TENANT)).state.entries['drift-high'].lastNotifiedAt).toBeNull()
    expect(await run()).toMatchObject({ status: 'sent', notified: 1 })
  })

  it('holds alerts when a signal source is unavailable rather than clearing them', async () => {
    await enable()
    await run()
    signals({ drift: { status: 'unavailable', note: 'x', findings: 0, high: 0 } })
    expect(await run()).toMatchObject({ status: 'nothing-to-send' })
    expect((await readAlertState(TENANT)).state.entries).toHaveProperty('drift-high')
  })

  it('skips the run entirely when no signal can be read', async () => {
    await enable()
    const unavailable = { status: 'unavailable', note: 'x' }
    mocks.drift.mockResolvedValue({ ...unavailable, hasBaseline: false, capturedAt: null, findings: 0, high: 0, medium: 0 })
    mocks.review.mockResolvedValue({ ...unavailable, pending: 0 })
    mocks.activity.mockResolvedValue({ ...unavailable, actions: 0, capped: false, failures: 0, freezeOverrides: 0, activeFreezes: [] })
    expect(await run()).toMatchObject({ status: 'skipped', reason: 'signals_unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('resolves the channel from configuration without exposing the full URL', () => {
    const channel = resolveAlertChannel()
    expect(channel).toMatchObject({ configured: true, host: 'prod-12.westus.logic.azure.com', format: 'teams' })
    vi.stubEnv('PORTAL360_ALERT_WEBHOOK_URL', 'https://alerts.contoso.com/hook')
    expect(resolveAlertChannel()).toMatchObject({ configured: false })
  })
})

describe('alerts run endpoint', () => {
  const post = (headers: Record<string, string> = {}) =>
    new NextRequest('http://localhost/api/power-platform/alerts/run', { method: 'POST', headers })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('PORTAL360_CRON_SECRET', 'a-long-shared-secret-value')
    mocks.auth.mockResolvedValue(null)
    mocks.permission.mockReturnValue(null)
    mocks.csrf.mockReturnValue(null)
  })
  afterEach(() => vi.unstubAllEnvs())

  it('rejects callers with neither a valid secret nor a session', async () => {
    expect((await runRoute(post())).status).toBe(401)
    expect((await runRoute(post({ 'x-portal360-cron-secret': 'wrong-secret-of-the-same-len' }))).status).toBe(401)
  })

  it('fails closed when no cron secret is configured', async () => {
    vi.stubEnv('PORTAL360_CRON_SECRET', '')
    expect((await runRoute(post({ 'x-portal360-cron-secret': '' }))).status).toBe(401)
  })

  it('requires CSRF for an interactive caller', async () => {
    mocks.auth.mockResolvedValue({ user: { email: 'admin@contoso.com' } })
    mocks.csrf.mockReturnValue(Response.json({ error: 'CSRF' }, { status: 403 }))
    expect((await runRoute(post())).status).toBe(403)
  })

  it('answers GET with 405 so a wrong verb fails loudly', async () => {
    expect((await runGet()).status).toBe(405)
  })
})
