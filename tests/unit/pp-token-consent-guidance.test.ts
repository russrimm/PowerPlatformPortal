import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cca = vi.hoisted(() => ({ obo: vi.fn(), refresh: vi.fn() }))
vi.mock('@/lib/delegatedCca', () => ({
  getDelegatedCca: async () => ({ acquireTokenOnBehalfOf: cca.obo, acquireTokenByRefreshToken: cca.refresh }),
}))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { describeClientApiError } from '@/lib/clientApiError'
import { getBAPDelegatedToken, getDataverseDelegatedToken, getPowerAutomateDelegatedToken } from '@/lib/ppToken'

const RAW_CONSENT_ERROR =
  "invalid_grant: AADSTS65001: The user or administrator has not consented to use the application " +
  "with ID '00000000-0000-4000-8000-000000000000' named 'Portal'. Send an interactive authorization " +
  'request for this user and resource. Trace ID: trace-secret Correlation ID: correlation-secret'

function unexpiredJwt() {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64')
  return `header.${payload}.signature`
}

async function rejection(promise: Promise<unknown>): Promise<DelegatedAuthRequiredError> {
  const err = await promise.then(() => null, (reason: unknown) => reason)
  expect(err).toBeInstanceOf(DelegatedAuthRequiredError)
  return err as DelegatedAuthRequiredError
}

describe('consent-required guidance for delegated resource tokens', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    cca.obo.mockReset().mockRejectedValue(new Error('invalid_grant: AADSTS50013: Assertion failed signature validation.'))
    cca.refresh.mockReset().mockRejectedValue(new Error(RAW_CONSENT_ERROR))
  })
  afterEach(() => vi.restoreAllMocks())

  it('names the Microsoft Flow Service permissions and the admin path without raw Entra text', async () => {
    const err = await rejection(getPowerAutomateDelegatedToken({
      userAccessToken: unexpiredJwt(), userIdToken: null, refreshToken: 'unit-refresh',
    }))

    expect(err.consentRequired).toBe(true)
    expect(err.clientDetail).toContain('Microsoft Flow Service')
    expect(err.clientDetail).toContain('Flows.Read.All')
    expect(err.clientDetail).toContain('Flows.Manage.All')
    expect(err.clientDetail).toContain('Enterprise applications > this portal > Permissions')
    expect(err.clientDetail).not.toMatch(/AADSTS|Trace ID|Correlation|trace-secret|correlation-secret|00000000-0000-4000/)
    // Operators still get the raw chain for diagnosis.
    expect(err.message).toContain('AADSTS65001')
  })

  it('keeps the guidance short enough for the client to display it verbatim', async () => {
    const err = await rejection(getPowerAutomateDelegatedToken({ refreshToken: 'unit-refresh' }))

    const shown = describeClientApiError({ status: 401, details: err.clientDetail, consentRequired: true }, 'flows')
    expect(shown).toEqual({ kind: 'consent', message: err.clientDetail })
  })

  it('leaves other resources on the generic consent message', async () => {
    const err = await rejection(getBAPDelegatedToken({ refreshToken: 'unit-refresh' }))

    expect(err.clientDetail).toContain('PowerApps Service')
    expect(err.clientDetail).not.toContain('Flows.Read.All')
  })

  it('names the Dataverse permission and keeps the guidance displayable verbatim', async () => {
    const err = await rejection(getDataverseDelegatedToken({
      userAccessToken: unexpiredJwt(), refreshToken: 'unit-refresh', instanceUrl: 'https://org00000000.crm.dynamics.com',
    }))

    expect(err.consentRequired).toBe(true)
    expect(err.clientDetail).toContain('Dataverse (Dynamics CRM) user_impersonation')
    expect(err.clientDetail).not.toMatch(/AADSTS|Trace ID|Correlation|trace-secret|correlation-secret|00000000-0000-4000/)
    expect(describeClientApiError({ status: 401, details: err.clientDetail, consentRequired: true }, 'Dataverse').message)
      .toBe(err.clientDetail)
  })

  it('reports a consent gap seen only on the on-behalf-of attempt when no refresh token can repeat it', async () => {
    cca.obo.mockReset().mockRejectedValue(new Error(RAW_CONSENT_ERROR))

    const err = await rejection(getDataverseDelegatedToken({
      userAccessToken: unexpiredJwt(), instanceUrl: 'https://org00000000.crm.dynamics.com',
    }))

    expect(err.reason).toBe('consent_required')
    expect(err.clientDetail).toContain('user_impersonation')
  })
})
