/**
 * Multi-tenant management types.
 *
 * Shared shapes used by the tenant registry, RBAC, token acquisition,
 * fan-out helpers and UI components.
 */

export type TenantAuthMode = 'delegated' | 'app-only'

export type TenantHealthStatus =
  | 'healthy'
  | 'slow'
  | 'degraded'
  | 'unauthorized'
  | 'unknown'

export interface TenantHealth {
  status: TenantHealthStatus
  latencyMs?: number
  checkedAt?: string
  message?: string
}

export interface RegisteredTenant {
  /** Entra ID directory (tenant) GUID. */
  tenantId: string
  /** Human-friendly name shown in the switcher. */
  displayName: string
  /** Primary verified domain (e.g. contoso.onmicrosoft.com). Optional. */
  domain?: string
  /**
   * `delegated` for the home tenant or read-only secondary tenants.
   * Read-only secondaries use tenant-specific delegated tokens for Azure
   * inventory and Users/Groups listings, not general Graph administration.
   * `app-only` for secondary tenants (client credentials against a
   * multi-tenant Entra app that has admin consent in the tenant).
   */
  authMode: TenantAuthMode
  /**
   * For `app-only` tenants: the Entra app client ID used for client
   * credentials. Falls back to `MULTITENANT_APP_CLIENT_ID` env var.
   */
  appOnlyClientId?: string
  /**
   * Reference (NAME ONLY) of the Key Vault secret holding the client
   * secret. The plaintext secret is NEVER persisted in the registry file.
   */
  appOnlySecretRef?: string
  /** Whether this tenant is the operator's "home" (signed-in) tenant. */
  isHome?: boolean
  addedBy?: string
  addedAt?: string
  lastHealth?: TenantHealth
}

/** Stable, browser-safe failure classes reported by `fanOutGraphFetch`. */
export type TenantFetchErrorCode =
  | 'invalid_request'
  | 'reauth_required'
  | 'unsupported_tenant'
  | 'token_unavailable'
  | 'timeout'
  | 'network_error'
  | 'unauthorized'
  | 'not_found'
  | 'throttled'
  | 'upstream_unavailable'
  | 'upstream_error'

export interface FanOutResult<T> {
  tenantId: string
  ok: boolean
  data?: T
  /** Static, client-safe message. Raw upstream text is logged server-side only. */
  error?: string
  errorCode?: TenantFetchErrorCode
  status?: number
  latencyMs: number
}
