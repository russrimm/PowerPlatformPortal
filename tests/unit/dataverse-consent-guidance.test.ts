import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  obo: vi.fn(),
  tokens: vi.fn(),
  ppDataverse: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/delegatedCca', () => ({
  getDelegatedCca: async () => ({ acquireTokenOnBehalfOf: mocks.obo, acquireTokenByRefreshToken: mocks.refresh }),
}))
vi.mock('@/lib/getServerToken', () => ({ getServerTokens: mocks.tokens }))
vi.mock('@/lib/ppToken', () => ({ getDataverseDelegatedToken: mocks.ppDataverse }))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { describeClientApiError } from '@/lib/clientApiError'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'

const RAW_CONSENT_ERROR =
  "invalid_grant: AADSTS65001: The user or administrator has not consented to use the application " +
  "with ID '00000000-0000-4000-8000-000000000000' named 'Portal'. Send an interactive authorization " +
  'request for this user and resource. Trace ID: trace-secret Correlation ID: correlation-secret'
const INSTANCE_URL = 'https://org00000000.crm.dynamics.com'

async function rejection(promise: Promise<unknown>): Promise<DelegatedAuthRequiredError> {
  const err = await promise.then(() => null, (reason: unknown) => reason)
  expect(err).toBeInstanceOf(DelegatedAuthRequiredError)
  return err as DelegatedAuthRequiredError
}

describe('Dataverse consent guidance for delegated token helpers', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.tokens.mockReset().mockResolvedValue({ accessToken: null, idToken: null, refreshToken: 'unit-refresh' })
    mocks.refresh.mockReset().mockRejectedValue(new Error(RAW_CONSENT_ERROR))
    mocks.obo.mockReset().mockRejectedValue(new Error('unexpected on-behalf-of call'))
    mocks.ppDataverse.mockReset()
  })
  afterEach(() => vi.restoreAllMocks())

  it('names the Dataverse permission and the admin path for a consent gap, without raw Entra text', async () => {
    const err = await rejection(getDataverseTokenForUser(INSTANCE_URL))

    expect(err.consentRequired).toBe(true)
    expect(err.clientDetail).toContain('Dataverse')
    expect(err.clientDetail).toContain('user_impersonation')
    expect(err.clientDetail).toContain('Enterprise applications > this portal > Permissions')
    expect(err.clientDetail).not.toMatch(/AADSTS|Trace ID|Correlation|trace-secret|correlation-secret|00000000-0000-4000/)
    // Operators still get the raw chain for diagnosis.
    expect(err.message).toContain('AADSTS65001')
    // The client shows it verbatim, so it must stay under the client's 300-character limit.
    expect(describeClientApiError({ status: 401, details: err.clientDetail, consentRequired: true }, 'Dataverse'))
      .toEqual({ kind: 'consent', message: err.clientDetail })
  })

  it('does not label an unrelated token failure as a consent gap', async () => {
    mocks.refresh.mockRejectedValue(new Error('network unreachable'))

    const err = await rejection(getDataverseTokenForUser(INSTANCE_URL))

    expect(err.reason).toBe('obo_failed')
    expect(err.consentRequired).toBeUndefined()
    expect(err.clientDetail).toBeUndefined()
  })

  it('keeps the consent guidance when the exchange failed with a plain error', async () => {
    mocks.tokens.mockResolvedValue({ accessToken: 'a', idToken: null, refreshToken: 'unit-refresh' })
    mocks.ppDataverse.mockRejectedValue(new Error(`Unable to acquire Dataverse delegated token. Errors: ${RAW_CONSENT_ERROR}`))

    const err = await rejection(getUserDataverseToken(INSTANCE_URL))

    expect(err.reason).toBe('consent_required')
    expect(err.clientDetail).toContain('user_impersonation')
    expect(err.clientDetail).not.toMatch(/AADSTS|Trace ID|Correlation/)
  })
})
