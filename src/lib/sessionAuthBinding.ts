import { resolveAuthProviderCredentials, resolveEntraCredentials } from './authConfig'
import { entraIssuer, isOrganizationTenant } from './entraIdentity'
import { normalizeGuid } from './identity'

export interface SessionAuthBinding {
  provider: 'azure-ad' | 'azure-devops'
  tenantId: string
  clientId: string
  accountTenantId?: string
  issuer?: string
  subject?: string
  /** Verified immutable `oid`; with `accountTenantId` it is the identity authorization binds to. */
  objectId?: string
  /** Present (false) only when the token says its email must not be used as a lookup key. */
  emailTrusted?: boolean
}

/** Configuration binding is separate from the cryptographically verified account identity. */
export function getSessionAuthBinding(
  provider: unknown,
  env: NodeJS.ProcessEnv = process.env,
): SessionAuthBinding | null {
  if (env.AUTH_DISABLED === '1' || (provider !== 'azure-ad' && provider !== 'azure-devops')) return null
  const primary = resolveEntraCredentials(env)
  const credentials = resolveAuthProviderCredentials(provider, env)
  if (!primary.clientId || !primary.clientSecret || !credentials?.clientId || !credentials.clientSecret) return null
  return {
    provider,
    tenantId: credentials.tenantId || 'organizations',
    clientId: credentials.clientId,
  }
}

export function hasCurrentSessionAuthBinding(payload: Record<string, unknown>): boolean {
  const expected = getSessionAuthBinding(payload.authProvider)
  const binding = payload.authBinding
  if (!expected || !binding || typeof binding !== 'object') return false
  return 'provider' in binding && binding.provider === expected.provider
    && 'tenantId' in binding && binding.tenantId === expected.tenantId
    && 'clientId' in binding && binding.clientId === expected.clientId
    && 'accountTenantId' in binding && isOrganizationTenant(binding.accountTenantId)
    && 'issuer' in binding && binding.issuer === entraIssuer(binding.accountTenantId)
    && 'subject' in binding && typeof binding.subject === 'string' && !!binding.subject
    && 'objectId' in binding && normalizeGuid(binding.objectId) !== null
    && (expected.tenantId === 'organizations' || expected.tenantId.toLowerCase() === binding.accountTenantId.toLowerCase())
}

/** Existing isolated UI fixtures are not provider sessions and must never load tokens. */
export function isSyntheticAuthSession(payload: Record<string, unknown>): boolean {
  return process.env.NODE_ENV !== 'production'
    && process.env.PORTAL360_ALLOW_SYNTHETIC_AUTH === '1'
    && payload.portal360SyntheticSession === true
    && payload.authProvider === undefined
    && payload.authBinding === undefined
    && payload.accessToken === undefined
    && payload.idToken === undefined
    && payload.refreshToken === undefined
}
