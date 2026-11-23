/**
 * Delegated Microsoft Graph client.
 *
 * Returns a Graph client that calls the Graph API as the *signed-in user*
 * via the On-Behalf-Of (OBO) flow, rather than as the service principal.
 * This enforces user-level RBAC, gives accurate audit-trail attribution
 * ("who did this?"), and respects least-privilege.
 *
 * Use this in any API route triggered by a human action. Reserve the
 * app-only `getGraphClient()` for true background jobs or for the small
 * set of Graph endpoints that only support Application permissions.
 *
 * Reference: https://learn.microsoft.com/azure/active-directory/develop/v2-oauth2-on-behalf-of-flow
 */

import 'server-only'
import {
  buildGraphClient,
  getGraphDelegatedToken,
  type GraphClient,
} from '@/lib/graphClient'
import { getServerTokens } from '@/lib/getServerToken'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'

/**
 * Missing server-side session tokens. Extends the canonical
 * `DelegatedAuthRequiredError` so `toClientError` maps it to
 * `401 reauth_required`; existing `instanceof DelegatedAuthError` checks
 * keep working.
 */
export class DelegatedAuthError extends DelegatedAuthRequiredError {
  constructor(message: string) {
    super('no_session', message)
    this.name = 'DelegatedAuthError'
  }
}

/**
 * Acquires a Microsoft Graph token for the current signed-in user via OBO.
 *
 * Throws `DelegatedAuthError` when no session tokens are available; API
 * error helpers return it as `401 reauth_required`.
 */
export async function getDelegatedGraphToken(options: { forceRefresh?: boolean } = {}): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()

  if (!accessToken && !idToken && !refreshToken) {
    throw new DelegatedAuthError(
      'No user session tokens available for delegated Graph call'
    )
  }

  return getGraphDelegatedToken({
    userAccessToken: accessToken ?? undefined,
    userIdToken: idToken ?? undefined,
    refreshToken: refreshToken ?? undefined,
    forceRefresh: options.forceRefresh,
  })
}

/**
 * Returns a Graph client authorized as the signed-in user.
 *
 * On 401, the client transparently re-acquires a fresh delegated token from
 * the same session, so a single expired access token does not break the
 * request.
 *
 * @example
 * ```ts
 * const client = await getDelegatedGraphClient()
 * const me = await client.api('/me').get()
 * ```
 */
export async function getDelegatedGraphClient(
  useBeta: boolean = false
): Promise<GraphClient> {
  const token = await getDelegatedGraphToken()
  return buildGraphClient(token, useBeta, () => getDelegatedGraphToken({ forceRefresh: true }), 'delegatedGraphClient')
}
