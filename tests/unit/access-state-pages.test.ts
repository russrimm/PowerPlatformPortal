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
