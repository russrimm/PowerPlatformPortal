import 'server-only'
import { createHash } from 'node:crypto'
import {
  ConfidentialClientApplication, type AuthenticationResult, type Configuration,
  type OnBehalfOfRequest, type RefreshTokenRequest,
} from '@azure/msal-node'
import { getServerTokens } from './getServerToken'
import { resolveAuthProviderCredentials } from './authConfig'
import { getRequestedTenantId } from './dal/tenant-context'
import { DelegatedAuthRequiredError } from './auth/errors'

const apps = new Map<string, ConfidentialClientApplication>()

class AccountDelegatedClient extends ConfidentialClientApplication {
  constructor(config: Configuration, private readonly accountTenantId: string) { super(config) }

  private checkTenant(result: AuthenticationResult | null): AuthenticationResult | null {
    if (result && (typeof result.tenantId !== 'string' || result.tenantId.toLowerCase() !== this.accountTenantId)) {
      throw Object.assign(new Error('The resource token organization did not match the signed-in account.'), { status: 409 })
    }
    return result
  }

  override async acquireTokenByRefreshToken(request: RefreshTokenRequest) {
    return this.checkTenant(await super.acquireTokenByRefreshToken(request))
  }

  override async acquireTokenOnBehalfOf(request: OnBehalfOfRequest) {
    return this.checkTenant(await super.acquireTokenOnBehalfOf(request))
  }
}

/** Share only within a verified account authority and the issuing OAuth client. */
export async function getDelegatedCca(): Promise<ConfidentialClientApplication> {
  const tokens = await getServerTokens()
  const binding = tokens.authBinding
  const credentials = resolveAuthProviderCredentials(tokens.authProvider ?? '')
  if (!binding?.accountTenantId || !credentials?.clientId || !credentials.clientSecret) {
    throw new DelegatedAuthRequiredError('no_session', 'Sign in again to establish the account authority.')
  }
  const selected = await getRequestedTenantId()
  if (selected?.toLowerCase() !== binding.accountTenantId) {
    throw Object.assign(new Error('Delegated access is unavailable for the selected tenant. Switch to the signed-in organization.'), { status: 409 })
  }
  const key = createHash('sha256').update(JSON.stringify([
    binding.accountTenantId, credentials.clientId, credentials.clientSecret,
  ])).digest('hex')
  const existing = apps.get(key)
  if (existing) return existing
  const app = new AccountDelegatedClient({
    auth: {
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
      authority: `https://login.microsoftonline.com/${binding.accountTenantId}`,
    },
    system: { loggerOptions: { piiLoggingEnabled: false } },
  }, binding.accountTenantId)
  if (apps.size >= 32) apps.delete(apps.keys().next().value!)
  apps.set(key, app)
  return app
}
