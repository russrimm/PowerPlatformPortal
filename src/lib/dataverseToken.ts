import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getDataverseTokenForUser as acquireDelegatedDataverseToken } from '@/lib/graphClient'


/**
 * Acquire a Dataverse token for the **signed-in user** (on-behalf-of).
 *
 * Dataverse evaluates the caller's own security roles, so a delegated token is
 * strictly safer than the portal's app-only application user — which is normally
 * a System Administrator and would let any authenticated portal user read or
 * write anything in the org.
 *
 * Returns `null` on ordinary acquisition failure so existing callers keep their
 * "no token → 500" branch, but rethrows {@link DelegatedAuthRequiredError} so the
 * route's error handler can surface a 401 `reauth_required` to the browser.
 */
export async function getDataverseTokenForUser(instanceUrl: string): Promise<string | null> {
  if (!instanceUrl) {
    console.error('[Dataverse Token] Missing instanceUrl')
    return null
  }

  try {
    return await acquireDelegatedDataverseToken(instanceUrl)
  } catch (err) {
    if (err instanceof DelegatedAuthRequiredError) throw err
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[Dataverse Token] Exception during delegated token acquisition:', msg)
    return null
  }
}

interface DataverseDelegatedOptions {
  userAccessToken: string
  userIdToken?: string | null
  refreshToken?: string | null
  dataverseUrl: string
}

export async function getDataverseDelegatedToken({
  dataverseUrl,
}: DataverseDelegatedOptions): Promise<string | null> {
  if (!dataverseUrl) {
    console.error('[Dataverse Delegated Token] Missing dataverseUrl')
    return null
  }

  return getDataverseTokenForUser(dataverseUrl)
}
