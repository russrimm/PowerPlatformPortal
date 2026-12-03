import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  POSTURE_SIGNALS,
  applyPostureResult,
  checkProblems,
  initialPostureEntries,
  postureChecks,
  postureSignals,
  type PostureEntries,
  type PostureSignal,
  type PostureTileBase,
} from '@/lib/power-platform/posture'

const session = vi.hoisted(() => ({ navScopes: [] as string[] | null }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { navScopes: session.navScopes } } }) }))

import Overview from '@/app/power-platform/Overview'
import { GlanceRow } from '@/app/power-platform/PosturePanel'

const tile = (overrides: Partial<PostureTileBase>): PostureTileBase => ({ status: 'unavailable', ...overrides })

/** The browser state after each named check answered with its tile; the others are still loading. */
function entriesWith(tiles: Partial<Record<PostureSignal, PostureTileBase>>): PostureEntries {
  let entries = initialPostureEntries()
  for (const signal of POSTURE_SIGNALS) {
    const answer = tiles[signal]
    if (answer) entries = applyPostureResult(entries, signal, { ok: true, tile: answer as never, generatedAt: '2026-11-22T12:00:00.000Z' })
  }
  return entries
}

const render = (entries: PostureEntries) =>
  renderToStaticMarkup(createElement(GlanceRow, {
    signals: postureSignals(entries), checks: postureChecks(entries), problems: checkProblems(entries),
  }))

/** One blocked check whose reason is the only one on the page. */
const renderBlocked = (blocked: Partial<PostureTileBase>) => render(entriesWith({ activity: tile(blocked) }))

describe('home overview access gate', () => {
  beforeEach(() => { session.navScopes = [] })

  it('names the Entra roles that grant the area and who can assign them, instead of "contact your administrator"', () => {
    const html = renderToStaticMarkup(createElement(Overview))
    expect(html).toContain('Power Platform access')
    expect(html).toContain('Your Entra administrator')
    expect(html).toContain('Global Administrator')
    expect(html).toContain('Power Platform Administrator')
    expect(html).toContain('Copy a request for your admin')
    expect(html).not.toContain('Contact your administrator')
    expect(html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/)
  })

  it('does not show the gate to an account that holds the area', () => {
    session.navScopes = ['powerPlatform']
    const html = renderToStaticMarkup(createElement(Overview))
    expect(html).toContain('Power Platform admin home')
    expect(html).not.toContain('data-access-cause')
  })
})

describe('tenant posture checks that failed to load', () => {
  const failures = (kinds: Partial<Record<PostureSignal, 'portal' | 'network'>>) => {
    let entries = initialPostureEntries()
    for (const signal of POSTURE_SIGNALS) {
      const kind = kinds[signal]
      if (kind) entries = applyPostureResult(entries, signal, { ok: false, failure: { kind } })
    }
    return entries
  }
  const renderWithRetry = (entries: PostureEntries) =>
    renderToStaticMarkup(createElement(GlanceRow, {
      signals: postureSignals(entries), checks: postureChecks(entries), problems: checkProblems(entries), onRetry: () => undefined,
    }))
  const everyCheck = Object.fromEntries(POSTURE_SIGNALS.map(signal => [signal, 'portal' as const]))
  // The explanation also says "Try again", so look for the button itself.
  const hasRetryButton = (html: string) => /<button[^>]*>(?:<svg[\s\S]*?<\/svg>)?Try again/.test(html)

  it('folds five checks that failed the same way into one line, with a Try again button', () => {
    const html = renderWithRetry(failures(everyCheck))
    expect(html.match(/All 5 checks failed because the portal hit an error\./g)).toHaveLength(1)
    expect(html).toContain('check the server log')
    expect(html).toContain('5 checks unavailable: why?')
    expect(hasRetryButton(html)).toBe(true)
    // The old merged sentence named every check as one failure and gave no cause.
    expect(html).not.toContain('Try refreshing')
    expect(html).not.toContain('Environments, Dataverse capacity')
  })

  it('keeps a portal error, a dropped connection, and an access gap on separate lines, and retries only the first two', () => {
    let entries = failures({ environments: 'portal', capacity: 'portal', drift: 'network' })
    entries = applyPostureResult(entries, 'review', {
      ok: true, generatedAt: '2026-11-22T12:00:00.000Z', tile: tile({ status: 'unauthorized', cause: 'consent_required' }) as never,
    })
    const html = renderWithRetry(entries)
    expect(html).toContain('2 checks failed because the portal hit an error.')
    expect(html).toContain('The portal could not be reached while loading this check.')
    expect(html).toContain('Admin consent is needed')
    expect(html).toContain('Affects: Environments, Dataverse capacity')
    expect(hasRetryButton(html)).toBe(true)
    expect(html).toContain('for 3 checks')
    expect(html).not.toMatch(/Try refreshing|data-access-cause="service_unavailable"/)
  })

  it('offers no Try again when nothing can be fixed by asking again, or when the page cannot retry', () => {
    const gap = entriesWith({ activity: tile({ status: 'unauthorized', cause: 'portal_permission', requiredPermission: 'audit.view' }) })
    expect(hasRetryButton(renderWithRetry(gap))).toBe(false)
    expect(hasRetryButton(render(failures(everyCheck)))).toBe(false)
  })
})

describe('tenant posture checks that could not run', () => {
  it('shows a healthy check as a figure, with no explanation', () => {
    const html = render(entriesWith({ activity: { status: 'ok', actions: 12, capped: false } as never }))
    expect(html).toContain('12')
    expect(html).toContain('Admin actions, 24 hours')
    expect(html).not.toContain('data-access-cause')
    expect(html).not.toContain('unavailable: why?')
  })

  it('says a missing portal permission needs a role, and who to ask', () => {
    const html = renderBlocked({ status: 'unauthorized', cause: 'portal_permission', requiredPermission: 'audit.view' })
    expect(html).toContain('data-access-cause="portal_permission"')
    expect(html).toContain('Your portal role does not include this')
    expect(html).toContain('audit.view: Portal Operator or Portal Admin')
    expect(html).toContain('Your portal administrator')
  })

  it('tells consent, an extra sign-in step, an expired session and a Microsoft denial apart', () => {
    const expected: Record<string, string> = {
      consent_required: 'Admin consent is needed',
      interaction_required: 'An extra sign-in step is needed',
      session_expired: 'Your sign-in expired',
      service_denied: 'Microsoft denied access',
    }
    for (const [cause, title] of Object.entries(expected)) {
      const html = renderBlocked({ status: 'unauthorized', cause: cause as never })
      expect(html, cause).toContain(title)
      expect(html).toContain(`data-access-cause="${cause}"`)
    }
  })

  it('never shows an unreadable store as empty, and keeps it distinct from "no data yet" and "not set up"', () => {
    const storage = renderBlocked({ cause: 'storage_unavailable' })
    expect(storage).toContain('Portal storage is unavailable')
    expect(storage).toContain('This is not the same as having no data')
    expect(storage).not.toContain('Nothing to show yet')
    expect(renderBlocked({ cause: 'no_data' })).toContain('Nothing to show yet')
    expect(renderBlocked({ cause: 'not_configured' })).toContain('This feature is not set up')
  })

  it('falls back to a neutral state when the server named no cause, and never prints the old bare labels', () => {
    const html = renderBlocked({ note: 'This signal could not be loaded.' })
    expect(html).toContain('data-access-cause="service_unavailable"')
    expect(html).not.toMatch(/>(Not permitted|Unavailable)</)
  })

  it('does not echo the tile note or any scope text it was given beyond vetted names', () => {
    const html = renderBlocked({
      status: 'unauthorized', cause: 'consent_required', note: 'AADSTS65001 tenant 11111111-1111-4111-8111-111111111111',
      requiredScopes: ['https://contoso-prod.crm.dynamics.com/.default'],
    })
    expect(html).not.toMatch(/AADSTS|11111111|contoso-prod/)
  })
})
