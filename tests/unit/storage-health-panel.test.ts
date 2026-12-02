import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { StorageHealthView, storeVerdict } from '@/app/multi-tenant/admin/StorageHealthPanel'
import { buildStoreHealth, LIMITS, summarize } from '@/lib/storageHealth/stores'
import type { BackendHealth, BackendId, StorageHealthReport, StorageReason, StorageStatus } from '@/lib/storageHealth/types'

const backend = (id: BackendId, status: StorageStatus, reason: StorageReason = status === 'ok' ? 'ok' : 'unexpected_error'): BackendHealth =>
  ({ id, label: id, status, reason, latencyMs: 7, checkedAt: '2026-12-02T12:00:00.000Z' })

function report(overrides: Partial<Record<BackendId, BackendHealth>>): StorageHealthReport {
  const backends = {
    redis: backend('redis', 'ok'),
    cosmos: backend('cosmos', 'ok'),
    'app-data': backend('app-data', 'ok'),
    'storage-history': backend('storage-history', 'ok'),
    ...overrides,
  } as Record<BackendId, BackendHealth>
  const stores = buildStoreHealth({ backends, env: { NODE_ENV: 'production', COSMOS_DB_ENDPOINT: 'https://x.example.test/' } as NodeJS.ProcessEnv, observed: [] })
  return {
    checkedAt: '2026-12-02T12:00:00.000Z', cached: false, ageSeconds: 0, overall: summarize(stores),
    backends: Object.values(backends), stores, observed: [], limits: [...LIMITS],
  }
}

const render = (props: Partial<Parameters<typeof StorageHealthView>[0]>) =>
  renderToStaticMarkup(createElement(StorageHealthView, { report: null, loading: false, error: null, onRefresh: () => undefined, ...props }))

describe('storage and durability panel', () => {
  it('tells operators plainly what is durable', () => {
    const html = render({ report: report({}) })
    expect(html).toContain('Storage and durability')
    expect(html).toContain('Sessions')
    expect(html).toContain('Redis, healthy')
    expect(html).toContain('Cosmos DB, healthy')
    expect(html).toContain('Every store is healthy and durable.')
    expect(html).toContain('Durable')
  })

  it('tells operators plainly what is not durable, and why', () => {
    const html = render({ report: report({ redis: backend('redis', 'not-configured', 'not_configured') }) })
    expect(html).toContain('In memory only, lost on restart')
    expect(html).toContain('Lost on restart')
    expect(html).toContain('Needs attention')
    expect(html).toContain('Every restart signs everyone out')
  })

  it('shows an unauthorized Cosmos DB as unavailable, never as empty', () => {
    const html = render({ report: report({ cosmos: backend('cosmos', 'unauthorized', 'forbidden') }) })
    expect(html).toContain('Cosmos DB not authorized: saved settings cannot be read or saved')
    expect(html).toContain('Action needed')
    expect(html).toContain('portal-standard-status-danger')
    expect(html).toContain('data-plane role')
  })

  it('never relies on color alone: every status pill has a text label and a hidden decorative icon', () => {
    const html = render({ report: report({ redis: backend('redis', 'unreachable', 'connect_failed') }) })
    const pills = html.match(/<span class="portal-standard-status[^"]*">.*?<\/span>/g) ?? []
    expect(pills.length).toBeGreaterThan(3)
    for (const pill of pills) {
      expect(pill).toContain('aria-hidden="true"')
      expect(pill.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim().length).toBeGreaterThan(2)
    }
  })

  it('is a labelled region with a live status and a keyboard-operable refresh button', () => {
    const html = render({ report: report({}) })
    expect(html).toContain('<section aria-labelledby="storage-health-heading"')
    expect(html).toContain('id="storage-health-heading"')
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
    expect(html).toMatch(/<button type="button"[^>]*>[\s\S]*Check again/)
    expect(html).toContain('<details')
    expect(html).toContain('<summary')
  })

  it('lets long text wrap on narrow screens', () => {
    const html = render({ report: report({}) })
    expect(html).toContain('break-words')
    expect(html).toContain('flex-col')
    expect(html).toContain('sm:flex-row')
    expect(html).toContain('flex-wrap')
  })

  it('uses theme tokens only, so both themes work', () => {
    const html = render({ report: report({}) })
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(html).not.toMatch(/style="/)
    expect(html).toContain('text-(--portal-standard-text)')
  })

  it('shows loading and error states without a report', () => {
    expect(render({ loading: true })).toContain('aria-busy="true"')
    expect(render({ loading: true })).toContain('Checking')
    const failed = render({ error: 'Only a portal administrator can view storage health.' })
    expect(failed).toContain('role="alert"')
    expect(failed).toContain('Only a portal administrator')
  })

  it('shows what this process has already seen go wrong, in plain words', () => {
    const base = report({})
    const html = render({
      report: {
        ...base,
        observed: [
          { component: 'sessions', mode: 'fallback', since: '2026-12-02T12:00:00.000Z', reason: 'backend_unavailable', failing: false, lastFailureAt: null, lastFailureReason: null },
          { component: 'audit', mode: 'primary', since: '2026-12-02T12:00:00.000Z', reason: 'ok', failing: true, lastFailureAt: '2026-12-02T12:30:00.000Z', lastFailureReason: 'forbidden' },
        ],
      },
    })
    expect(html).toContain('Sessions: running on its local fallback.')
    expect(html).toContain('Audit trail: a write failed.')
    expect(html).toContain('data-plane role')
  })

  it('labels each verdict by durability', () => {
    const stores = report({ redis: backend('redis', 'not-configured', 'not_configured') }).stores
    const byId = Object.fromEntries(stores.map(store => [store.id, storeVerdict(store)]))
    expect(byId.sessions).toEqual({ label: 'Lost on restart', tone: 'warning' })
    expect(byId['tenant-registry']).toEqual({ label: 'Single instance only', tone: 'info' })
    expect(byId.caches).toEqual({ label: 'By design', tone: 'info' })
    expect(byId['user-settings']).toEqual({ label: 'Durable', tone: 'success' })
  })
})
