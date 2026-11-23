/**
 * Per-tenant Microsoft Graph token acquisition.
 *
 * Routing:
 *   - Home tenant → reuse the signed-in user's delegated (OBO) token.
 *   - Graph-enabled secondary tenant → app-only client credentials flow against the
 *     multi-tenant Entra app. Secrets are pulled from Azure Key Vault by
 *     reference (the registry stores the secret NAME, never the plaintext).
 *   - Delegated read-only secondary tenant → reject generic Graph acquisition.
 *
 * Token caching:
 *   - Delegated home-tenant tokens are managed by the existing session/OBO
 *     code path; nothing to cache here.
 *   - App-only tokens are cached in-process for the lifetime of the token
 *     minus a 60-second safety margin. A future enhancement can move this
 *     into Redis via `tokenStore` for cross-instance sharing.
 */

import 'server-only'
import { DefaultAzureCredential, type TokenCredential } from '@azure/identity'
import { getDelegatedGraphToken } from '@/lib/delegatedGraph'
import { getTenant } from '@/lib/tenants/registry'
import { tokenStore } from '@/lib/tokenStore'
import { requireAccountTenantId } from '@/lib/accountTenant'

interface CachedAppOnlyToken {
  token: string
  expiresAt: number
}

/**
 * In-process token cache (fast path for the same Node instance).
 * `tokenStore` is consulted for cross-instance sharing (Redis when configured,
 * memory map otherwise — same store the OAuth session tokens already use).
 */
const tokenCache = new Map<string, CachedAppOnlyToken>()
const secretCache = new Map<string, { secret: string; expiresAt: number }>()
const SECRET_CACHE_TTL_MS = 5 * 60 * 1000
const APP_ONLY_TOKEN_KEY_PREFIX = 'app-only-graph:'

let cachedKeyVaultCredential: TokenCredential | null = null
const KEYVAULT_SCOPE = 'https://vault.azure.net/.default'
const KEYVAULT_API_VERSION = '7.4'

function getKeyVaultCredential(): TokenCredential {
  if (cachedKeyVaultCredential) return cachedKeyVaultCredential
  cachedKeyVaultCredential = new DefaultAzureCredential()
  return cachedKeyVaultCredential
}

/**
 * Read a secret from Azure Key Vault via REST (avoids adding the
 * `@azure/keyvault-secrets` package). Uses DefaultAzureCredential — works
 * with managed identity in production and developer credentials locally.
 */
async function readKeyVaultSecret(name: string): Promise<string> {
  const cached = secretCache.get(name)
  if (cached && cached.expiresAt > Date.now()) return cached.secret

  const vaultUri = (process.env.MULTITENANT_KEYVAULT_URI || '').replace(/\/$/, '')
  if (!vaultUri) {
    throw new Error(
      'MULTITENANT_KEYVAULT_URI is not configured — cannot resolve secondary-tenant client secrets'
    )
  }

  const credential = getKeyVaultCredential()
  const tokenResult = await credential.getToken(KEYVAULT_SCOPE)
  if (!tokenResult?.token) {
    throw new Error('Failed to acquire Key Vault access token')
  }

  const url = `${vaultUri}/secrets/${encodeURIComponent(name)}?api-version=${KEYVAULT_API_VERSION}`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${tokenResult.token}` } })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(
      `Key Vault returned ${res.status} for secret '${name}': ${text.slice(0, 200)}`
    )
  }
  const payload = (await res.json()) as { value?: string }
  if (!payload.value) {
    throw new Error(`Key Vault secret '${name}' is empty`)
  }
  secretCache.set(name, { secret: payload.value, expiresAt: Date.now() + SECRET_CACHE_TTL_MS })
  return payload.value
}

interface TokenResponse {
  access_token: string
  expires_in: number
  token_type: string
}

async function acquireAppOnlyToken(tenantId: string): Promise<string> {
  const cached = tokenCache.get(tenantId)
  if (cached && cached.expiresAt > Date.now()) return cached.token

  // Cross-instance lookup via tokenStore (Redis in prod, memory in dev).
  // Treats the tenantId-scoped key as a pseudo-session ID.
  try {
    const stored = await tokenStore.get(`${APP_ONLY_TOKEN_KEY_PREFIX}${tenantId}`)
    if (stored?.accessToken && stored.expiresAt && stored.expiresAt > Date.now()) {
      tokenCache.set(tenantId, { token: stored.accessToken, expiresAt: stored.expiresAt })
      return stored.accessToken
    }
  } catch {
    // Fall through to fresh acquisition.
  }

  const tenant = await getTenant(tenantId)
  if (!tenant) throw new Error(`Tenant ${tenantId} is not registered`)
  if (tenant.authMode !== 'app-only') {
    throw new Error(
      `Tenant ${tenantId} is not configured for app-only auth (authMode=${tenant.authMode})`
    )
  }

  const clientId =
    tenant.appOnlyClientId ||
    process.env.MULTITENANT_APP_CLIENT_ID ||
    process.env.AUTH_MICROSOFT_ENTRA_ID_ID ||
    process.env.AUTH_AZURE_AD_CLIENT_ID ||
    process.env.AZURE_CLIENT_ID
  if (!clientId) {
    throw new Error('No client ID configured for multi-tenant app-only auth')
  }
  if (!tenant.appOnlySecretRef) {
    throw new Error(`Tenant ${tenantId} has no appOnlySecretRef configured`)
  }

  const clientSecret = await readKeyVaultSecret(tenant.appOnlySecretRef)

  const tokenUrl = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'client_credentials',
    scope: 'https://graph.microsoft.com/.default',
  })

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Token endpoint returned ${res.status}: ${text.slice(0, 300)}`)
  }

  const payload = (await res.json()) as TokenResponse
  if (!payload.access_token) {
    throw new Error('Token endpoint response did not include an access token')
  }
  const expiresAt = Date.now() + Math.max(0, (payload.expires_in - 60)) * 1000
  tokenCache.set(tenantId, { token: payload.access_token, expiresAt })
  // Best-effort cross-instance write (failures fall back to in-process cache).
  try {
    await tokenStore.set(`${APP_ONLY_TOKEN_KEY_PREFIX}${tenantId}`, {
      accessToken: payload.access_token,
      expiresAt,
    })
  } catch {
    // Ignore; the in-process cache still holds the token.
  }
  return payload.access_token
}

/**
 * Get a Microsoft Graph access token scoped to the given tenant.
 *
 * - For the home tenant, returns the signed-in user's delegated token.
 * - For Graph-enabled secondary tenants, returns an app-only token from the multi-tenant
 *   Entra app via client credentials.
 * - Delegated secondary tenants use dedicated Azure/directory adapters, not this Graph helper.
 */
export async function getTenantGraphToken(tenantId: string): Promise<string> {
  const home = await requireAccountTenantId()
  if (home && tenantId === home) {
    return getDelegatedGraphToken()
  }
  const tenant = await getTenant(tenantId)
  if (tenant?.authMode === 'delegated') {
    throw Object.assign(new Error('This secondary tenant supports only the dedicated read-only Azure, Users, and Groups views, not general Graph operations.'), { status: 501 })
  }
  // Check registration here, before any cache lookup, so a tenant that was
  // removed or reconfigured cannot keep being served a previously cached token.
  if (!tenant) throw new Error(`Tenant ${tenantId} is not registered`)
  if (tenant.authMode !== 'app-only') {
    throw new Error(
      `Tenant ${tenantId} is not configured for app-only auth (authMode=${tenant.authMode})`
    )
  }
  return acquireAppOnlyToken(tenantId)
}

/** Test-only. */
export function _clearTokenCache(): void {
  tokenCache.clear()
  secretCache.clear()
  cachedKeyVaultCredential = null
}
