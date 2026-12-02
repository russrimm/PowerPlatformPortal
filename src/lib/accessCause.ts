import type { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import type { TileCause } from '@/lib/power-platform/posture'

const MAX_SCOPES = 10

/**
 * The cause a page should show for a delegated-auth failure, read from the
 * typed error the token helpers throw. Mirrors the 401 contract in
 * `api-errors.ts`: a consent gap is its own cause, `obo_failed` is the
 * MFA / Conditional Access challenge, and every other reason is a session the
 * portal can no longer use.
 */
export function causeFromDelegatedAuth(error: Pick<DelegatedAuthRequiredError, 'reason' | 'requiredScopes'>): TileCause {
  if (error.reason === 'consent_required') {
    const scopes = (error.requiredScopes ?? []).filter(scope => typeof scope === 'string').slice(0, MAX_SCOPES)
    return { cause: 'consent_required', ...(scopes.length ? { requiredScopes: scopes } : {}) }
  }
  if (error.reason === 'obo_failed') return { cause: 'interaction_required' }
  return { cause: 'session_expired' }
}
