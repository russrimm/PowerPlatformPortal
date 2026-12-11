import { describe, expect, it } from 'vitest'

import { failureFromCaught, readPanelFailure, throwPanelFailure, PanelFailureError } from '@/lib/panelFailure'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('readPanelFailure', () => {
  it('maps an expired session to the shared state, not the machine code', async () => {
    const failure = await readPanelFailure(json(401, { error: 'reauth_required' }), 'external models')
    expect(failure.access?.cause).toBe('session_expired')
    expect(failure.access?.action.kind).toBe('sign-in')
    expect(failure.message).not.toContain('reauth_required')
  })

  it('keeps consent distinct from a portal role', async () => {
    const failure = await readPanelFailure(json(401, { error: 'reauth_required', consentRequired: true }), 'credit limits')
    expect(failure.access?.cause).toBe('consent_required')
  })

  it('names a closed-vocabulary cause for inventory and storage codes', async () => {
    expect((await readPanelFailure(json(403, { code: 'inventory_forbidden' }), 'environments')).access?.cause).toBe('service_denied')
    expect((await readPanelFailure(json(503, { code: 'storage_unavailable', storageReason: 'forbidden' }), 'environments')).access?.cause).toBe('storage_unavailable')
  })

  it('never turns a bare 403 into a role claim', async () => {
    const failure = await readPanelFailure(json(403, { error: 'Forbidden' }), 'credit limits')
    expect(failure.access).toBeNull()
    expect(failure.message).not.toMatch(/role/i)
  })

  it('does not show raw server text that is not a plain sentence', async () => {
    const failure = await readPanelFailure(json(500, { error: 'x'.repeat(400) }), 'credit limits')
    expect(failure.access).toBeNull()
    expect(failure.message.length).toBeLessThan(200)
  })

  it('reads an empty body as a failure, not as data', async () => {
    const failure = await readPanelFailure(new Response('', { status: 500 }), 'credit limits')
    expect(failure.message).toBeTruthy()
  })
})

describe('throwPanelFailure and failureFromCaught', () => {
  it('round-trips the failure through a catch block', async () => {
    const caught = await throwPanelFailure(json(401, {}), 'credit limits').catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(PanelFailureError)
    expect(failureFromCaught(caught, 'fallback').access?.cause).toBe('session_expired')
  })

  it('falls back for other errors', () => {
    expect(failureFromCaught(new Error('Your security token is unavailable.'), 'fallback')).toEqual({
      message: 'Your security token is unavailable.',
      access: null,
    })
    expect(failureFromCaught('boom', 'fallback')).toEqual({ message: 'fallback', access: null })
  })
})
