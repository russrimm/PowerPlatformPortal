import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import AdminActivityClient from '@/app/power-platform/governance/admin-activity/AdminActivityClient'
import AlertsClient from '@/app/power-platform/governance/alerts/AlertsClient'
import { AttentionStrip, AtAGlance, NeedsAttention } from '@/app/power-platform/PosturePanel'
import { PostureProvider } from '@/app/power-platform/PostureProvider'
import { ConfirmProvider } from '@/components/ui/use-confirm'
import {
  applyPostureResult, checkProblems, initialPostureEntries,
  type PostureReport, type PostureSignal, type PostureTileBase,
} from '@/lib/power-platform/posture'

describe('admin activity page', () => {
  it('renders its filters, loading table, and change freeze form before data arrives', () => {
    const markup = renderToStaticMarkup(
      createElement(ConfirmProvider, null, createElement(AdminActivityClient)),
    )
    expect(markup).toContain('Admin activity')
    expect(markup).toContain('id="activity-range"')
    expect(markup).toContain('Before an incident')
    expect(markup).toContain('aria-label="Declare a change freeze window"')
    expect(markup).toContain('Windows do not block anyone')
  })
})

describe('alerts page and posture panel', () => {
  const panel = () => renderToStaticMarkup(
    createElement(PostureProvider, null, createElement(NeedsAttention), createElement(AtAGlance)),
  )

  it('renders the alerts page in its loading state', () => {
    const markup = renderToStaticMarkup(createElement(AlertsClient))
    expect(markup).toContain('Alerts')
    expect(markup).toContain('Loading alert settings')
  })

  it('renders the posture panel with an accessible loading state and refresh control', () => {
    const markup = panel()
    expect(markup).toContain('aria-labelledby="posture-heading"')
    expect(markup).toContain('Loading tenant posture')
    expect(markup).toContain('Refresh')
  })

  it('shows a visible Needs attention heading and reserves room for the strip and one placeholder per check while loading', () => {
    const markup = panel()
    expect(markup).toMatch(/<h2 id="posture-heading"[^>]*>Needs attention<\/h2>/)
    expect(markup).not.toContain('sr-only">Needs attention')
    expect(markup).toContain('min-h-24')
    expect(markup).toContain('Checking your tenant: 0 of 5 checks have finished.')
    // No check has answered, so none is called failed or empty; each has its own placeholder.
    expect(markup.match(/animate-pulse/g)).toHaveLength(5)
    expect(markup).not.toContain('unavailable: why?')
  })
})

describe('attention strip', () => {
  const now = new Date('2026-11-22T12:00:00.000Z')
  const ok = { status: 'ok' as const }
  const report = (overrides: Partial<PostureReport> = {}): PostureReport => ({
    generatedAt: now.toISOString(),
    environments: { ...ok, total: 4, managed: 4, unknownManaged: 0, bySku: { Production: 4 }, unmanagedCritical: 0 },
    capacity: { ...ok, buckets: [], highestPercent: 40, highestLabel: 'Database capacity' },
    drift: { ...ok, hasBaseline: true, capturedAt: now.toISOString(), findings: 0, high: 0, medium: 0 },
    review: { ...ok, pending: 0 },
    activity: { ...ok, actions: 0, capped: false, failures: 0, freezeOverrides: 0, activeFreezes: [] },
    ...overrides,
  })
  const render = (value: Partial<PostureReport>, extra: Record<string, unknown> = {}) => renderToStaticMarkup(
    createElement(AttentionStrip, {
      signals: value, checks: value, problems: [], updatedAt: now.toISOString(), loading: false, onRefresh: () => undefined,
      now, ...extra,
    }),
  )
  const blocked = (tile: { status: 'unavailable' | 'unauthorized' }) => ({ ...tile, note: 'x', cause: 'service_unavailable' as const })
  const noCapacity = { buckets: [], highestPercent: null, highestLabel: null }
  const noActivity = { actions: 0, capped: false, failures: 0, freezeOverrides: 0, activeFreezes: [] }
  const problemsFor = (tiles: Partial<Record<PostureSignal, PostureTileBase>>) => {
    let entries = initialPostureEntries()
    for (const [signal, tile] of Object.entries(tiles)) {
      entries = applyPostureResult(entries, signal as PostureSignal, { ok: true, tile: tile as never, generatedAt: now.toISOString() })
    }
    return checkProblems(entries)
  }
  it('gives a plain all-clear only when all five checks ran', () => {
    const markup = render(report())
    expect(markup).toContain('Nothing needs attention. All 5 checks ran.')
  })

  it('says how many checks ran and how many could not when some are missing', () => {
    const markup = render(report({
      capacity: { ...blocked({ status: 'unauthorized' }), ...noCapacity },
      activity: { ...blocked({ status: 'unavailable' }), ...noActivity },
    }))
    expect(markup).toContain('No issues found in 3 of 5 checks; 2 could not run.')
    expect(markup).not.toContain('Nothing needs attention')
  })

  it('does not claim a clean result when no check could run', () => {
    const none = report({
      environments: { ...blocked({ status: 'unavailable' }), total: 0, managed: 0, unknownManaged: 0, bySku: {}, unmanagedCritical: 0 },
      capacity: { ...blocked({ status: 'unavailable' }), ...noCapacity },
      drift: { ...blocked({ status: 'unavailable' }), hasBaseline: false, capturedAt: null, findings: 0, high: 0, medium: 0 },
      review: { ...blocked({ status: 'unavailable' }), pending: 0 },
      activity: { ...blocked({ status: 'unavailable' }), ...noActivity },
    })
    const markup = render(none)
    expect(markup).toContain('None of the 5 checks could run')
    expect(markup).not.toMatch(/No issues found|Nothing needs attention/)
  })

  it('warns that the list may be incomplete when items are shown and a check could not run', () => {
    const markup = render(report({
      review: { ...ok, pending: 2 },
      capacity: { ...blocked({ status: 'unavailable' }), ...noCapacity },
    }))
    expect(markup).toContain('2 requests waiting for human review.')
    expect(markup).toContain('1 of 5 checks could not run, so this list may be incomplete.')
  })

  it('never reads a check that has not answered yet as a clean result', () => {
    const { activity: _activity, review: _review, ...answered } = report()
    const markup = render(answered)
    expect(markup).toContain('Checking your tenant: 3 of 5 checks have finished.')
    expect(markup).not.toMatch(/Nothing needs attention|No issues found/)
    const withItem = render({ ...answered, drift: { ...ok, hasBaseline: true, capturedAt: now.toISOString(), findings: 2, high: 2, medium: 0 } })
    expect(withItem).toContain('2 high-severity changes from your approved baseline.')
    expect(withItem).toContain('Still checking 2 of 5 checks.')
  })

  it('shows three rows and offers every item behind "Show all N"', () => {
    const many = report({
      drift: { ...ok, hasBaseline: true, capturedAt: now.toISOString(), findings: 3, high: 3, medium: 0 },
      capacity: { ...ok, buckets: [], highestPercent: 100, highestLabel: 'Database capacity' },
      review: { ...ok, pending: 2 },
      activity: { ...ok, actions: 9, capped: false, failures: 1, freezeOverrides: 1, activeFreezes: [] },
    })
    const markup = render(many)
    expect(markup.match(/portal-pill/g)).toHaveLength(3)
    expect(markup).toContain('Show all 5')
    expect(markup).toContain('aria-expanded="false"')
    // The most serious items come first, so a closed list never hides a critical one behind a minor one.
    expect(markup.indexOf('high-severity')).toBeLessThan(markup.indexOf('over its entitlement'))
    expect(render(report({ review: { ...ok, pending: 1 } }))).not.toContain('Show all')
  })

  it('offers one Fix access action that goes to the consent recovery path when consent is missing', () => {
    const tile = { status: 'unauthorized' as const, note: 'x', cause: 'consent_required' as const, requiredScopes: ['https://service.powerapps.com/.default'] }
    const value = report({
      environments: { ...tile, total: 0, managed: 0, unknownManaged: 0, bySku: {}, unmanagedCritical: 0 },
      capacity: { ...tile, ...noCapacity },
    })
    const markup = render(value, { problems: problemsFor({ environments: value.environments, capacity: value.capacity }) })
    expect(markup.match(/Fix access/g)).toHaveLength(1)
    expect(markup).toContain('href="/multi-tenant/admin"')
    expect(markup).toContain('2 checks need admin consent before they can run.')
    expect(markup).not.toMatch(/href="\/api\/auth/)
  })

  it('uses the shared sign-in recovery, not a link, when only the session needs refreshing', () => {
    const value = report({ review: { status: 'unauthorized', note: 'x', cause: 'session_expired', pending: 0 } })
    const markup = render(value, { problems: problemsFor({ review: value.review }) })
    expect(markup).toContain('1 check needs you to sign in again.')
    expect(markup).toMatch(/<button[^>]*>Fix access<\/button>/)
    expect(markup).not.toMatch(/<a [^>]*>Fix access/)
    expect(markup).not.toContain('/api/auth/')
  })

  it('offers no access action for a failure that is not about access', () => {
    const value = report({ review: { status: 'unavailable', note: 'x', cause: 'storage_unavailable', pending: 0 } })
    const markup = render(value, { problems: problemsFor({ review: value.review }) })
    expect(markup).not.toContain('Fix access')
  })

  it('offers Try again beside the out-of-date notice only while nothing is loading', () => {
    const retry = (extra: Record<string, unknown>) => render(report(), { staleFigures: true, onRetry: () => undefined, ...extra })
    expect(retry({})).toMatch(/Refreshing failed[\s\S]*<button[^>]*>(?:<svg[\s\S]*?<\/svg>)?Try again<\/button>/)
    expect(retry({ loading: true })).not.toContain('Try again')
    expect(render(report(), { staleFigures: true })).not.toContain('Try again')
  })
})
