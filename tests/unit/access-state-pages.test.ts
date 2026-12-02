import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { PostureTileBase } from '@/lib/power-platform/posture'

const session = vi.hoisted(() => ({ navScopes: [] as string[] | null }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { navScopes: session.navScopes } } }) }))

import Overview from '@/app/power-platform/Overview'
import { PostureTile } from '@/app/power-platform/PosturePanel'

const tile = (overrides: Partial<PostureTileBase>): PostureTileBase => ({ status: 'unavailable', ...overrides })
const render = (props: Partial<Parameters<typeof PostureTile>[0]>) =>
  renderToStaticMarkup(createElement(PostureTile, {
    title: 'Admin activity, 24 hours', href: '/power-platform/governance/admin-activity', tile: tile({}), value: '0', ...props,
  }))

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
    expect(html).toContain('What do you need to manage?')
    expect(html).not.toContain('data-access-cause')
  })
})

describe('tenant posture tiles', () => {
  it('shows a healthy tile as before', () => {
    const html = render({ tile: { status: 'ok' }, value: '12 actions', detail: '0 failed' })
    expect(html).toContain('12 actions')
    expect(html).not.toContain('data-access-cause')
  })

  it('says a missing portal permission needs a role, and who to ask', () => {
    const html = render({ tile: tile({ status: 'unauthorized', cause: 'portal_permission', requiredPermission: 'audit.view' }) })
    expect(html).toContain('data-access-cause="portal_permission"')
    expect(html).toContain('Role needed')
    expect(html).toContain('Needs Portal Operator or Portal Admin. Ask your portal administrator.')
  })

  it('tells consent, an extra sign-in step, an expired session and a Microsoft denial apart', () => {
    const expected: Record<string, string> = {
      consent_required: 'Consent needed',
      interaction_required: 'Extra sign-in needed',
      session_expired: 'Sign-in expired',
      service_denied: 'Denied by Microsoft',
    }
    for (const [cause, label] of Object.entries(expected)) {
      const html = render({ tile: tile({ status: 'unauthorized', cause: cause as never }) })
      expect(html, cause).toContain(label)
      expect(html).toContain(`data-access-cause="${cause}"`)
    }
  })

  it('never shows an unreadable store as empty, and keeps it distinct from "no data yet" and "not set up"', () => {
    const storage = render({ tile: tile({ cause: 'storage_unavailable' }) })
    expect(storage).toContain('Storage unavailable')
    expect(storage).toContain('Ask your portal operator to check storage.')
    expect(storage).not.toContain('No data yet')
    expect(render({ tile: tile({ cause: 'no_data' }) })).toContain('No data yet')
    expect(render({ tile: tile({ cause: 'not_configured' }) })).toContain('Not set up')
  })

  it('falls back to a neutral state when the server named no cause, and never prints the old bare labels', () => {
    const html = render({ tile: tile({ note: 'This signal could not be loaded.' }) })
    expect(html).toContain('data-access-cause="service_unavailable"')
    expect(html).not.toMatch(/>(Not permitted|Unavailable)</)
  })

  it('is plain text inside the tile link, with no nested control', () => {
    const html = render({ tile: tile({ status: 'unauthorized', cause: 'consent_required' }) })
    expect(html).toMatch(/^<a /)
    expect(html.match(/<(button|a)\b/g)).toHaveLength(1)
  })

  it('does not echo the tile note or any scope text it was given beyond vetted names', () => {
    const html = render({
      tile: tile({
        status: 'unauthorized', cause: 'consent_required', note: 'AADSTS65001 tenant 11111111-1111-4111-8111-111111111111',
        requiredScopes: ['https://contoso-prod.crm.dynamics.com/.default'],
      }),
    })
    expect(html).not.toMatch(/AADSTS|11111111|contoso-prod/)
  })
})
