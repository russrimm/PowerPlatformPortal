import 'server-only'

import { ConfidentialClientApplication } from '@azure/msal-node'
import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import { getServerTokens } from '@/lib/getServerToken'
import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'

/** Acquire only for an authorized explicit directory; never fall back to app-only. */
export async function getTenantDelegatedTokenForUser(
  tenantId: string, scopes: string[], resource: 'Azure' | 'Microsoft Graph' | 'Power Platform' | 'Dataverse',
): Promise<string> {
  const context = await authorizeTenant('portal.read', tenantId)
  const tokens = await getServerTokens()
  if (!tokens.refreshToken || (tokens.authProvider && tokens.authProvider !== 'azure-ad')) {
    throw new DelegatedAuthRequiredError('no_user_token', undefined, scopes,
      'Use the primary Portal 360 sign-in for tenant-specific browsing.')
  }
  const clientId = process.env.AUTH_MICROSOFT_ENTRA_ID_ID || process.env.AUTH_AZURE_AD_CLIENT_ID || process.env.AZURE_CLIENT_ID
  const clientSecret = process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET || process.env.AUTH_AZURE_AD_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('Portal sign-in app credentials are not configured.')
  const authority = `https://login.microsoftonline.com/${context.tenantId}`
  const app = new ConfidentialClientApplication({
    auth: { clientId, clientSecret, authority },
    system: { loggerOptions: { piiLoggingEnabled: false } },
  })
  try {
    const result = await app.acquireTokenByRefreshToken({
      refreshToken: tokens.refreshToken, scopes, authority,
    })
    if (!result?.accessToken) throw new DelegatedAuthRequiredError('no_user_token')
    if (result.tenantId.toLowerCase() !== context.tenantId.toLowerCase()) {
      throw new TenantAccessError(`${resource} authentication returned a different tenant.`, 403)
    }
    return result.accessToken
  } catch (error) {
    if (isDelegatedAuthRequiredError(error) || error instanceof TenantAccessError) throw error
    // Inspect verified Entra codes only; never publish or log raw MSAL text.
    const message = error instanceof Error ? error.message : ''
    if (/AADSTS65001\b/.test(message)) {
      throw new DelegatedAuthRequiredError('consent_required', undefined, scopes,
        `The sign-in app needs ${resource} delegated consent in the selected tenant.`)
    }
    if (/AADSTS(50194|700016)\b/.test(message)) {
      throw Object.assign(new Error('The sign-in app is not configured for this tenant.'), { status: 409 })
    }
    if (/AADSTS(50020|50034|90072)\b/.test(message)) {
      throw new TenantAccessError('The signed-in account is not available in the selected tenant.', 403)
    }
    if (/invalid_grant|interaction_required|AADSTS(50076|50079|50173)\b/i.test(message)) {
      throw new DelegatedAuthRequiredError('invalid_grant', undefined, scopes,
        'Interactive authentication is required. Use the native portal for tenant-specific challenges.')
    }
    throw new Error(`Unable to acquire a delegated ${resource} token for the selected tenant.`)
  }
}
