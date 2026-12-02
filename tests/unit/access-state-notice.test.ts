import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { AccessStateNotice } from '@/components/ui/access-state'
import { ACCESS_CAUSES, accessStateForCause, guideUrl, resolveAccessState } from '@/lib/accessState'

const options = { subject: 'admin activity', canRetry: true }
const render = (props: Parameters<typeof AccessStateNotice>[0]) => renderToStaticMarkup(createElement(AccessStateNotice, props))

describe('AccessStateNotice panel', () => {
  it('shows the title, cause, owner, requirement and one primary action for a missing portal permission', () => {
    const state = resolveAccessState(
      { status: 403, body: { code: 'portal_permission_required', requiredPermission: 'audit.view' } },
      options,
    )!
    const html = render({ state })
    expect(html).toContain('role="alert"')
    expect(html).toContain('data-access-cause="portal_permission"')
    expect(html).toContain('<h2')
    expect(html).toContain('Your portal role does not include this')
    expect(html).toContain('Who can fix this')
    expect(html).toContain('Your portal administrator')
    expect(html).toContain('What is needed')
    expect(html).toContain('audit.view: Portal Operator or Portal Admin')
    expect(html).toContain('Copy a request for your admin')
    expect(html.match(/portal-btn-primary/g)).toHaveLength(1)
  })

  it('offers the shared sign-in for an expired session and an extra sign-in step', () => {
    for (const body of [{ error: 'reauth_required' }, { error: 'reauth_required', interactionRequired: true }]) {
      const html = render({ state: resolveAccessState({ status: 401, body }, options)! })
      expect(html).toContain('Sign in again')
      expect(html).toContain('Who can fix this')
      expect(html).toContain('>You<')
    }
  })

  it('offers a retry only when the page supplied one', () => {
    const state = accessStateForCause({ cause: 'storage_unavailable' }, options)
    expect(render({ state, onRetry: () => undefined })).toContain('Try again')
    const withoutRetry = accessStateForCause({ cause: 'storage_unavailable' }, { subject: 'guardrails' })
    expect(render({ state: withoutRetry })).not.toContain('Try again')
    expect(render({ state: withoutRetry })).toContain('Open the permissions guide')
  })

  it('deep-links the guide section for the cause, in a new tab with a hidden label', () => {
    for (const cause of ACCESS_CAUSES.filter(item => item !== 'no_data')) {
      const html = render({ state: accessStateForCause({ cause }, options) })
      expect(html).toContain(`href="${guideUrl(cause)}"`)
      expect(html).toContain('rel="noopener noreferrer"')
      expect(html).toContain('(opens in a new tab)')
    }
  })

  it('uses a polite status for informational states and has no action for "no data"', () => {
    const noData = render({ state: accessStateForCause({ cause: 'no_data' }, options) })
    expect(noData).toContain('role="status"')
    expect(noData).not.toContain('<button')
    expect(noData).not.toContain('<a ')
    expect(render({ state: accessStateForCause({ cause: 'not_configured' }, options) })).toContain('role="status"')
  })

  it('keeps a live region for copy feedback and uses the heading level it is given', () => {
    const html = render({ state: accessStateForCause({ cause: 'consent_required' }, options), headingLevel: 3 })
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain('<h3')
  })

  it('names the storage reason only when the server supplied one', () => {
    const plain = render({ state: accessStateForCause({ cause: 'storage_unavailable' }, options) })
    const admin = render({ state: accessStateForCause({ cause: 'storage_unavailable', storageReason: 'timeout' }, options) })
    expect(plain).not.toContain('did not answer in time')
    expect(admin).toContain('did not answer in time')
  })

  it('escapes anything it renders and never echoes a hostile subject as markup', () => {
    const state = accessStateForCause({ cause: 'consent_required' }, { subject: '<img src=x onerror=alert(1)>' })
    const html = render({ state })
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })
})

describe('AccessStateNotice compact variant', () => {
  it('is plain text with no controls, so it can sit inside a tile link', () => {
    for (const cause of ACCESS_CAUSES) {
      const html = render({ state: accessStateForCause({ cause }, options), variant: 'compact' })
      expect(html, cause).not.toMatch(/<(button|a|textarea|input|h[1-6])\b/)
      expect(html).not.toContain('role=')
      expect(html).toContain(`data-access-cause="${cause}"`)
    }
  })

  it('says what is wrong and who to ask in a few words', () => {
    const html = render({
      state: resolveAccessState({ status: 403, body: { requiredPermission: 'audit.view' } }, options)!,
      variant: 'compact',
    })
    expect(html).toContain('Role needed')
    expect(html).toContain('Needs Portal Operator or Portal Admin. Ask your portal administrator.')
  })
})
