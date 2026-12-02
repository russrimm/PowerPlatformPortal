import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import AdminActivityClient from '@/app/power-platform/governance/admin-activity/AdminActivityClient'
import AlertsClient from '@/app/power-platform/governance/alerts/AlertsClient'
import PosturePanel, { AttentionCard } from '@/app/power-platform/PosturePanel'
import { ConfirmProvider } from '@/components/ui/use-confirm'
import type { PostureReport } from '@/lib/power-platform/posture'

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
  it('renders the alerts page in its loading state', () => {
    const markup = renderToStaticMarkup(createElement(AlertsClient))
    expect(markup).toContain('Alerts')
    expect(markup).toContain('Loading alert settings')
  })

  it('renders the posture panel with an accessible loading state and refresh control', () => {
    const markup = renderToStaticMarkup(createElement(PosturePanel))
    expect(markup).toContain('aria-labelledby="posture-heading"')
    expect(markup).toContain('Loading tenant posture')
    expect(markup).toContain('Refresh')
  })

  it('shows a visible Needs attention heading and reserves room for the attention card while loading', () => {
    const markup = renderToStaticMarkup(createElement(PosturePanel))
    expect(markup).toMatch(/<h2 id="posture-heading"[^>]*>Needs attention<\/h2>/)
    expect(markup).not.toContain('sr-only">Needs attention')
    // One placeholder card plus five tile placeholders, so the loaded layout does not shift the page.
    expect(markup.match(/animate-pulse/g)).toHaveLength(6)
  })
})

describe('attention card', () => {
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
  const render = (value: PostureReport) => renderToStaticMarkup(createElement(AttentionCard, { report: value, now }))
  const blocked = (tile: { status: 'unavailable' | 'unauthorized' }) => ({ ...tile, note: 'x', cause: 'service_unavailable' as const })

  it('gives a plain all-clear only when all five checks ran', () => {
    const markup = render(report())
    expect(markup).toContain('Nothing needs attention. All 5 checks ran.')
  })

  it('says how many checks ran and how many could not when some are missing', () => {
    const markup = render(report({
      capacity: { ...blocked({ status: 'unauthorized' }), buckets: [], highestPercent: null, highestLabel: null },
      activity: { ...blocked({ status: 'unavailable' }), actions: 0, capped: false, failures: 0, freezeOverrides: 0, activeFreezes: [] },
    }))
    expect(markup).toContain('No issues found in 3 of 5 checks; 2 could not run.')
    expect(markup).not.toContain('Nothing needs attention')
  })

  it('does not claim a clean result when no check could run', () => {
    const none = report({
      environments: { ...blocked({ status: 'unavailable' }), total: 0, managed: 0, unknownManaged: 0, bySku: {}, unmanagedCritical: 0 },
      capacity: { ...blocked({ status: 'unavailable' }), buckets: [], highestPercent: null, highestLabel: null },
      drift: { ...blocked({ status: 'unavailable' }), hasBaseline: false, capturedAt: null, findings: 0, high: 0, medium: 0 },
      review: { ...blocked({ status: 'unavailable' }), pending: 0 },
      activity: { ...blocked({ status: 'unavailable' }), actions: 0, capped: false, failures: 0, freezeOverrides: 0, activeFreezes: [] },
    })
    const markup = render(none)
    expect(markup).toContain('None of the 5 checks could run')
    expect(markup).not.toMatch(/No issues found|Nothing needs attention/)
  })

  it('warns that the list may be incomplete when items are shown and a check could not run', () => {
    const markup = render(report({
      review: { ...ok, pending: 2 },
      capacity: { ...blocked({ status: 'unavailable' }), buckets: [], highestPercent: null, highestLabel: null },
    }))
    expect(markup).toContain('2 requests waiting for human review.')
    expect(markup).toContain('1 of 5 checks could not run, so this list may be incomplete.')
  })
})
