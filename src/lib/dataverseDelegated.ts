import 'server-only'

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { dataverseConsentDetail } from '@/lib/auth/consentGuidance'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { normalizeDataverseUrl } from '@/lib/validators'

function getDelegatedFailureReason(error: unknown) {
  const message = error instanceof Error ? error.message.toLowerCase() : ''
  if (message.includes('consent')) return 'consent_required' as const
  if (message.includes('invalid_grant')) return 'invalid_grant' as const
  if (message.includes('expired')) return 'token_expired' as const
  return 'obo_failed' as const
}

/**
 * Acquire a Dataverse token for the signed-in user.
 *
 * User-triggered routes must not fall back to the portal's app-only Dataverse
 * identity because that turns the BFF into a confused deputy.
 */
export async function getUserDataverseToken(instanceUrl: string): Promise<string> {
  const normalizedUrl = normalizeDataverseUrl(instanceUrl)
  if (!normalizedUrl) {
    throw new Error('Invalid Dataverse instance URL')
  }

  const { accessToken, idToken, refreshToken } = await getServerTokens()
  if (!accessToken && !idToken && !refreshToken) {
    throw new DelegatedAuthRequiredError('no_user_token')
  }

  try {
    const token = await getDataverseDelegatedToken({
      userAccessToken: accessToken ?? undefined,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
      instanceUrl: normalizedUrl,
    })

    if (!token) {
      throw new DelegatedAuthRequiredError('obo_failed')
    }

    return token
  } catch (error) {
    if (error instanceof DelegatedAuthRequiredError) throw error
    const reason = getDelegatedFailureReason(error)
    throw new DelegatedAuthRequiredError(
      reason,
      'A delegated Dataverse token could not be acquired.',
      undefined,
      reason === 'consent_required' ? dataverseConsentDetail() : undefined,
    )
  }
}
