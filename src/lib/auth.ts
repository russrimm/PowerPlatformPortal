import { logger } from '@/lib/logger';
import { randomUUID } from 'crypto';
import NextAuth from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import AzureAD from 'next-auth/providers/azure-ad';
import { ensureAuthRuntimeUrlAlignment,resolveAuthProviderCredentials,resolveEntraCredentials } from './authConfig';
import { getAuthCookieConfig } from './authCookies';
import { summarizeExpectedAuthFailure } from './authLogging';
import {
decodeNavScopes,
encodeNavScopes,
resolveNavScopesFromClaims,
type NavScope,
} from './navPermissions';
import { resolveRoleFromClaims } from './rbac';
import { isEmailTrusted } from './identity';
import { getSessionAuthBinding,hasCurrentSessionAuthBinding,isSyntheticAuthSession,type SessionAuthBinding } from './sessionAuthBinding';
import { tokenStore } from './tokenStore';
import { verifyEntraIdentity } from './entraIdentity';

// Extend the session type to include role
// Note: Tokens are NOT in session to avoid 431 header size errors
// Use getServerTokens() from '@/lib/getServerToken' to access tokens server-side
declare module 'next-auth' {
  interface Session {
    user?: {
      email?: string
      name?: string
      role?: 'admin' | 'operator' | 'viewer'
      tenantId?: string
      /** Verified `oid`; with `tenantId` the immutable identity authorization binds to. */
      objectId?: string
      /** `false` when the token says the email must not be used as an authorization lookup key. */
      emailTrusted?: boolean
      /** Server-derived resource selection; never an authorization grant. */
      resourceTenantId?: string
      accountId?: string
      /**
       * Workload areas the user's Entra directory roles reveal in the left nav.
       * `undefined` means unrestricted — see src/lib/navPermissions.ts.
       */
      navScopes?: NavScope[]
    }
    /** Set when token refresh or session recovery fails; use to force re-authentication on the client. */
    error?: string
    /** Safe issuing-provider discriminator for UI behavior, not an authorization grant. */
    authProvider?: SessionAuthBinding['provider']
  }
  interface JWT { 
    accessToken?: string
    idToken?: string
    refreshToken?: string
    expiresAt?: number
    authProvider?: string
    role?: 'admin' | 'operator' | 'viewer'
    /** Encoded nav scope set; absent means unrestricted. */
    navScopes?: string
    error?: string
    portal360SyntheticSession?: boolean
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    authBinding?: SessionAuthBinding
  }
}

/**
 * Throttle map for "tokens lost" warnings, keyed by jti.
 * Prevents log spam when SessionProvider polls /api/auth/session repeatedly
 * after the in-memory token store has been wiped (e.g., dev server restart).
 */
const tokensLostLogThrottle = new Map<string, number>()
const TOKENS_LOST_LOG_THROTTLE_MS = 5 * 60 * 1000 // 5 minutes per jti

/** Shape of the minimal cookie payload written by the custom JWT encoder. */
interface MinimalJwtPayload {
  email: string | undefined
  name: string | undefined
  role: string | undefined
  /** Encoded nav scope set (see src/lib/navPermissions.ts); absent = unrestricted. */
  navScopes?: string
  sub: string | undefined
  jti: string
  authProvider?: string
  authBinding?: SessionAuthBinding
  portal360SyntheticSession?: boolean
}

/**
 * Shape of a decoded JWT cookie (both minimal session tokens and OAuth
 * check-cookies such as pkce/state/nonce).
 */
interface JwtCookiePayload extends Partial<MinimalJwtPayload> {
  /** Present only on OAuth check-cookies (pkce / state / nonce). */
  value?: string
  iat?: number
  exp?: number
  [key: string]: unknown
}

/**
 * Refresh the access token using the refresh token
 */
async function refreshAccessToken(token: JWT): Promise<JWT> {
  try {
    if (!hasCurrentSessionAuthBinding(token)) return { ...token, error: 'SessionConfigurationChanged' }
    const authProvider = token.authBinding?.provider
    const { clientId, clientSecret } = resolveAuthProviderCredentials(authProvider ?? '') ?? {}
    const tenantId = token.authBinding?.accountTenantId

    if (!clientId || !clientSecret || !tenantId || !token.refreshToken) {
      console.error('[auth] Cannot refresh token: missing configuration or refresh token')
      return { ...token, error: 'RefreshAccessTokenError' }
    }

    const url = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`
    
    const tokenParams: Record<string, string> = {
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: token.refreshToken as string,
    }
    
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(tokenParams),
    })

    const refreshedTokens = await response.json()

    if (!response.ok) {
      // SECURITY: whitelist log fields. Entra error bodies don't normally contain
      // tokens, but a future change to the conditional could leak. Logging only
      // the documented diagnostic fields keeps the audit trail useful without risk.
      console.error('[auth] Token refresh failed:', {
        error: refreshedTokens?.error,
        error_codes: refreshedTokens?.error_codes,
        error_description: refreshedTokens?.error_description,
        trace_id: refreshedTokens?.trace_id,
      })
      throw refreshedTokens
    }


    if (typeof refreshedTokens.access_token !== 'string' || !refreshedTokens.access_token
      || typeof refreshedTokens.expires_in !== 'number' || !Number.isFinite(refreshedTokens.expires_in)
      || refreshedTokens.expires_in <= 0) throw new Error('Invalid Entra refresh response')
    if (refreshedTokens.id_token) {
      const identity = await verifyEntraIdentity(refreshedTokens.id_token, clientId, tenantId)
      if (identity.sub !== token.authBinding?.subject
        || String(identity.oid).toLowerCase() !== token.authBinding?.objectId) throw new Error('Refreshed account changed')
    }
    return {
      ...token,
      accessToken: refreshedTokens.access_token,
      idToken: refreshedTokens.id_token ?? token.idToken,
      expiresAt: Date.now() + (refreshedTokens.expires_in * 1000),
      refreshToken: refreshedTokens.refresh_token ?? token.refreshToken, // Fall back to old refresh token
      authProvider,
    }
  } catch (error) {
    console.error('[auth] Error refreshing access token:', error)
    return {
      ...token,
      error: 'RefreshAccessTokenError',
    }
  }
}

// NextAuth v5 environment variable priorities. Resolved in src/lib/authConfig.ts
// so /api/ready checks the same variables this provider is built from.
const { clientId, clientSecret, tenantId } = resolveEntraCredentials()

// Log which env vars are supplying the credentials (no values — length only to detect truncation)
if (process.env.NODE_ENV !== 'production') {
  const secretSource = process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET ? 'AUTH_MICROSOFT_ENTRA_ID_SECRET'
    : process.env.AUTH_AZURE_AD_CLIENT_SECRET ? 'AUTH_AZURE_AD_CLIENT_SECRET'
    : process.env.AZURE_CLIENT_SECRET ? 'AZURE_CLIENT_SECRET'
    : '(none)'
  const idSource = process.env.AUTH_MICROSOFT_ENTRA_ID_ID ? 'AUTH_MICROSOFT_ENTRA_ID_ID'
    : process.env.AUTH_AZURE_AD_CLIENT_ID ? 'AUTH_AZURE_AD_CLIENT_ID'
    : process.env.AZURE_CLIENT_ID ? 'AZURE_CLIENT_ID'
    : '(none)'
  logger.debug(`[auth][config] clientId from ${idSource} (${clientId?.length ?? 0} chars), secret from ${secretSource} (${clientSecret?.length ?? 0} chars)`)
}
// Snapshot the configuration used to construct the OAuth providers. A warm
// worker must not stamp a new binding onto a sign-in through an old provider.
const configuredAuthBindings = new Map([
  ['azure-ad', getSessionAuthBinding('azure-ad')],
  ['azure-devops', getSessionAuthBinding('azure-devops')],
])
const disabled = process.env.AUTH_DISABLED === '1'
const isProduction = process.env.NODE_ENV === 'production'
const allowSyntheticAuth = process.env.PORTAL360_ALLOW_SYNTHETIC_AUTH === '1'

// Belt-and-braces: synthetic-auth is a test-only bypass that lets a caller
// with AUTH_SECRET mint an admin session without OAuth. validateAuthConfig()
// already rejects this at boot from instrumentation.ts, but this local guard
// ensures the code path is unreachable even if boot-time validation is skipped
// (e.g. edge runtime, alternate entry point).
if (isProduction && allowSyntheticAuth) {
  throw new Error(
    '[auth] PORTAL360_ALLOW_SYNTHETIC_AUTH=1 is forbidden in production'
  )
}

const authCookieConfig = getAuthCookieConfig(isProduction)
ensureAuthRuntimeUrlAlignment()


// Use AUTH_SECRET (v5 preferred) with NEXTAUTH_SECRET fallback.
// NEVER seed a static default secret. Missing secret fails closed at runtime via
// validateAuthConfig() (called from instrumentation.ts) so that staging/preview slots
// cannot silently boot with a forgeable signing key.
const resolvedSecret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET

// Prefer tenant-specific issuer when tenant is configured to reduce cross-tenant auth variance.
// Fallback to /organizations for generic multi-tenant sign-in.
const issuer = tenantId
  ? `https://login.microsoftonline.com/${tenantId}/v2.0`
  : 'https://login.microsoftonline.com/organizations/v2.0'

// Scopes for the primary Entra app. Declared once and passed to BOTH the authorization
// request AND the token exchange. Auth.js v5 (oauth4webapi) does NOT auto-forward
// authorization.params.scope to a custom `token` endpoint config, which causes Entra
// v2.0 to reject the code-for-token exchange with:
//   AADSTS28003: Provided value for the input parameter scope cannot be empty
// Keep these two arrays in lockstep.
//
// IMPORTANT: Entra v2.0 issues ONE access token per request, for ONE resource. Mixing
// scopes from multiple resource audiences (Graph + ARM + Azure SQL) in the same
// /authorize → /token flow causes AADSTS28003 and related failures. Keep the interactive
// login scope narrowed to a single resource (Microsoft Graph) plus OIDC + offline_access.
// Delegated resource-specific tokens for Azure Resource Manager and Dataverse
// are acquired later server-side via refresh-token exchange in:
//   - src/lib/azureToken.ts
// Those helpers exchange the user's refresh_token for a resource-scoped access token
// (scope=https://management.azure.com/.default, etc.), which is the supported Entra v2.0
// pattern for multi-resource applications. PAX Fabric SQL is separate and uses
// service-principal client credentials in src/lib/paxFabricClient.ts.
const PRIMARY_AUTH_SCOPE = 'openid profile email offline_access User.Read'

// Entra's v2.0 endpoints are fully determined by the issuer, so declare them
// explicitly instead of letting Auth.js discover them.
//
// PERFORMANCE: when `authorization.url` is absent, Auth.js v5 issues an outbound
// OIDC discovery request to `${issuer}/.well-known/openid-configuration` on EVERY
// sign-in click, before it can build the redirect URL. That is a cold DNS + TLS +
// HTTP round trip to login.microsoftonline.com sitting directly in the path
// between the user pressing "Sign In" and the browser leaving for Entra — i.e. a
// spinner that appears frozen for seconds. The metadata never varies for a fixed
// tenant, so hard-coding the endpoint removes the request entirely.
//
// The callback leg is unaffected: Auth.js already skips discovery there because
// `token.url` below is set explicitly.
const AUTHORIZATION_ENDPOINT = issuer.replace('/v2.0', '/oauth2/v2.0/authorize')
const TOKEN_ENDPOINT = issuer.replace('/v2.0', '/oauth2/v2.0/token')

// NextAuth v5 requires providers array to be present even if empty
const providers = !disabled && clientId && clientSecret ? [
  AzureAD({
    clientId,
    clientSecret,
    issuer,
    checks: ['pkce', 'state', 'nonce'],
    // Use client_secret_post so credentials go in the POST body (not the Authorization header).
    // Auth.js v5 uses oauth4webapi's authorizationCodeGrantRequest which defaults to
    // client_secret_basic (HTTP Basic Auth). Entra returns invalid_client for that format
    // in some configurations. client_secret_post matches Microsoft's documented token flow.
    client: { token_endpoint_auth_method: 'client_secret_post' },
    authorization: {
      // Explicit endpoint — skips the OIDC discovery round trip on every sign-in.
      url: AUTHORIZATION_ENDPOINT,
      params: { 
        // Use query mode so the authorization code arrives on the callback reliably.
        // Some hosting/proxy setups can interfere with cross-site POST callbacks (form_post).
        response_mode: 'query',
        response_type: 'code',
        // Keep initial interactive login scopes minimal and delegated for a SINGLE
        // resource (Microsoft Graph). Entra v2.0 issues one access token per request,
        // for one resource — mixing Graph + ARM + Azure SQL scopes here causes
        // AADSTS28003 on the /token exchange. Delegated resource-specific tokens
        // for ARM and Dataverse are acquired later via refresh-token exchange;
        // PAX Fabric SQL uses a separate app-only service principal.
        scope: PRIMARY_AUTH_SCOPE,
        prompt: 'select_account',
      } 
    },
    profile(profile, tokens) {
      return {
        id: profile.sub,
        email: profile.email,
        name: profile.name,
      }
    },
    token: {
      url: TOKEN_ENDPOINT,
      // Explicitly forward scope on the token exchange. When `token` is overridden as an
      // object in Auth.js v5, oauth4webapi does not automatically re-use
      // authorization.params.scope, so it posts scope= (empty) which Entra v2.0 rejects
      // with AADSTS28003. Keep in sync with authorization.params.scope above.
      params: {
        scope: PRIMARY_AUTH_SCOPE,
      },
      // token.conform IS called by Auth.js v5 after the built-in token exchange.
      // Use it to log the raw Entra response so auth failures are easier to diagnose.
      async conform(response: Response) {
        const body = await response.clone().json()
        if (body.error) {
          console.error('[auth][token-response]', JSON.stringify({
            error: body.error,
            error_description: body.error_description,
            error_codes: body.error_codes,
            trace_id: body.trace_id,
          }))
        }
        return response
      },
    }
  }),
] : []

// Warn if authentication is not properly configured
if (!providers.length && process.env.NODE_ENV !== 'production') {
  console.warn('[auth] Azure AD provider not configured. Set AUTH_AZURE_AD_CLIENT_ID/SECRET/TENANT_ID or AZURE_* equivalents.')
}

/**
 * Custom Auth.js logger that surfaces the underlying cause of OAuth failures.
 *
 * Auth.js v5's default logger prints the top-level error (e.g. `OAuthCallbackError`)
 * but hides the `.cause` chain — which is where the actionable detail lives
 * (missing PKCE cookie, `invalid_client`, `redirect_uri_mismatch`, state mismatch, etc.).
 * Without this the user only sees the generic "cookie was lost" message on the login
 * page and has no way to diagnose the real problem from server logs.
 *
 * SECURITY: We serialize error name/message/cause but NEVER dump the whole error
 * object (Auth.js sometimes attaches request/response objects that can contain
 * auth codes or partial tokens). All redactable fields are whitelisted explicitly.
 */
function serializeAuthError(err: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4 || err == null) return { value: String(err) }
  if (err instanceof Error) {
    const out: Record<string, unknown> = {
      name: err.name,
      message: err.message,
    }
    // Auth.js OAuth errors expose diagnostic fields directly on the error.
    const anyErr = err as unknown as Record<string, unknown>
    for (const field of ['type', 'code', 'kind', 'error', 'error_description', 'error_uri', 'error_codes', 'trace_id', 'correlation_id', 'timestamp'] as const) {
      if (anyErr[field] !== undefined) out[field] = anyErr[field]
    }
    if (err.stack) out.stack = err.stack.split('\n').slice(0, 8).join('\n')
    if ('cause' in err && err.cause) out.cause = serializeAuthError(err.cause, depth + 1)
    return out
  }
  if (typeof err === 'object') {
    // Whitelist common OAuth error shape only. Auth.js v5 wraps OAuth failures as
    // `{ err: Error, providerId, ... }` on `error.cause`, so recurse into `err`.
    const obj = err as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of ['name', 'message', 'error', 'error_description', 'error_codes', 'trace_id', 'correlation_id', 'code', 'type', 'providerId', 'checks'] as const) {
      if (obj[key] !== undefined) out[key] = obj[key]
    }
    if (obj.err !== undefined) out.err = serializeAuthError(obj.err, depth + 1)
    return out
  }
  return { value: String(err) }
}

const authLogger = {
  error(error: Error) {
    // Expired or abandoned sign-ins (missing PKCE/state cookie) are user-recoverable.
    const expectedFailure = summarizeExpectedAuthFailure(error)
    if (expectedFailure) {
      console.warn('[auth]', expectedFailure)
      return
    }
    // Extract the deepest cause with an OAuth-shaped payload for a one-line summary.
    const serialized = serializeAuthError(error)
    console.error('[auth][error]', JSON.stringify(serialized))
  },
  warn(code: string) {
    console.warn('[auth][warn]', code)
  },
  debug(message: string, metadata?: unknown) {
    if (process.env.AUTH_DEBUG === '1') {
      console.debug('[auth][debug]', message, metadata ?? '')
    }
  },
}

// NextAuth v5 - export auth, handlers, signIn, signOut directly from NextAuth result
const nextAuthResult = NextAuth({
  // Opt-in only. NextAuth debug logs OAuth callbacks and token-endpoint errors,
  // which can include auth codes and partial tokens. Never enable by default.
  debug: process.env.AUTH_DEBUG === '1',
  logger: authLogger,
  secret: resolvedSecret,
  trustHost: true, // Required for hosted deployments that use forwarded host headers
  session: { 
    strategy: 'jwt',
    maxAge: 24 * 60 * 60, // 24 hours absolute lifetime
    // Re-issue the JWT after 15 minutes of activity so a stolen cookie has a tight
    // replay window. The underlying jti / server-side token store entry remains
    // stable across re-issues, so refresh-token rotation continues to work.
    updateAge: 15 * 60,
  },
  pages: {
    signIn: '/', // Redirect to home page for sign-in
    signOut: '/signout', // Custom sign out page
  },
  // Use custom jwt encode/decode to store tokens separately
  jwt: {
    // Reduce JWT size by only storing minimal data in cookie
    async encode({ token, secret, maxAge }) {
      try {
        const sourceToken = (token || {}) as Record<string, unknown>

        // Auth.js uses JWT for OAuth check cookies (pkce/state/nonce).
        // Preserve those payloads exactly so callback validation can parse `value`.
        if (typeof sourceToken.value === 'string') {
          const jwt = await import('jsonwebtoken')
          const secretKey = Array.isArray(secret) ? secret[0] : secret
          return jwt.sign(sourceToken, secretKey, {
            algorithm: 'HS256',
            expiresIn: maxAge || 60 * 15,
          })
        }

        const synthetic = isSyntheticAuthSession(sourceToken)
        if (!synthetic && !hasCurrentSessionAuthBinding(sourceToken)) {
          throw new Error('Session authentication configuration changed; sign in again.')
        }

        // Store only essential data in JWT cookie
        // DO NOT include iat/exp - jwt.sign() generates these automatically
        const minimalToken: MinimalJwtPayload = {
          email: typeof sourceToken?.email === 'string' ? sourceToken.email : undefined,
          name: typeof sourceToken?.name === 'string' ? sourceToken.name : undefined,
          role: typeof sourceToken?.role === 'string' ? sourceToken.role : undefined,
          navScopes: typeof sourceToken?.navScopes === 'string' ? sourceToken.navScopes : undefined,
          sub: typeof sourceToken?.sub === 'string' ? sourceToken.sub : undefined,
          authProvider: typeof sourceToken?.authProvider === 'string' ? sourceToken.authProvider : undefined,
          authBinding: synthetic ? undefined : token?.authBinding,
          portal360SyntheticSession:
            allowSyntheticAuth && sourceToken?.portal360SyntheticSession === true ? true : undefined,
          jti: '', // populated below
        }
        
        // Preserve existing jti or generate new one
        const existingJti = typeof sourceToken?.jti === 'string' && sourceToken.jti ? sourceToken.jti : undefined
        const sessionId: string = existingJti ?? randomUUID()
        const tokenPayload: MinimalJwtPayload = { ...minimalToken, jti: sessionId }
        
        // Check if we have tokens to store
        const hasTokens = !!(sourceToken?.accessToken || sourceToken?.idToken || sourceToken?.refreshToken)
        
        
        if (!synthetic && hasTokens) {
          // Store full token data server-side (uses Redis in production, memory in dev)
          await tokenStore.set(sessionId, {
            accessToken: sourceToken.accessToken as string | undefined,
            idToken: sourceToken.idToken as string | undefined,
            refreshToken: sourceToken.refreshToken as string | undefined,
            expiresAt: sourceToken.expiresAt as number | undefined,
            authProvider: sourceToken.authProvider as string | undefined,
            authBinding: token?.authBinding,
          })
        } else if (!synthetic && existingJti) {
          // No tokens in this encode call, but we have an existing jti
          // This happens on subsequent requests - tokens should already be in store
          // Verify they exist, don't overwrite with empty data
          const existingTokens = await tokenStore.get(sessionId)
          if (!existingTokens) {
            // console.warn('[JWT Encode] No tokens in store for existing session:', sessionId)
          }
          // If tokens exist in store, we're good - just re-encode the JWT with same jti
        } else {
          // console.warn('[JWT Encode] No tokens to store for session:', sessionId, 'token keys:', Object.keys(token || {}))
        }
        
        // Use jwt.sign() which will automatically add iat and exp
        const jwt = await import('jsonwebtoken')
        const secretKey = Array.isArray(secret) ? secret[0] : secret
        // jwt.sign accepts `object` as its first parameter; no cast required.
        const encoded = jwt.sign(tokenPayload, secretKey, { 
          algorithm: 'HS256',
          expiresIn: maxAge || 86400 // 24 hours default
        })
        return encoded
      } catch (error) {
        console.error('[JWT Encode] Error in custom encode:', error)
        throw error // Don't fall back - we need to know if this fails
      }
    },
    async decode({ token, secret }) {
      if (!token) return null
      
      try {
        const jwt = await import('jsonwebtoken')
        const secretKey = Array.isArray(secret) ? secret[0] : secret
        const decoded = jwt.verify(token, secretKey, { algorithms: ['HS256'] }) as JwtCookiePayload

        // Preserve OAuth check-token payloads (pkce/state/nonce).
        if (typeof decoded?.value === 'string') {
          return decoded
        }

        if (isSyntheticAuthSession(decoded)) return decoded
        if (!hasCurrentSessionAuthBinding(decoded)) return null
        
        // Retrieve full token data from server-side store
        if (decoded.jti) {
          const storedTokens = await tokenStore.get(decoded.jti)
          if (storedTokens) {
            if (storedTokens.authProvider !== decoded.authProvider
              || JSON.stringify(storedTokens.authBinding) !== JSON.stringify(decoded.authBinding)) return null
            return {
              ...decoded,
              ...storedTokens,
            }
          }
        }
        
        return decoded
      } catch (error) {
        console.error('[JWT Decode] Error in custom decode:', error)
        return null
      }
    },
  },
  cookies: {
    sessionToken: {
      name: authCookieConfig.sessionToken,
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: process.env.NODE_ENV === 'production',
      },
    },
    callbackUrl: {
      name: authCookieConfig.callbackUrl,
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: process.env.NODE_ENV === 'production',
      },
    },
    csrfToken: {
      name: authCookieConfig.csrfToken,
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: process.env.NODE_ENV === 'production',
      },
    },
    pkceCodeVerifier: {
      name: authCookieConfig.pkceCodeVerifier,
      options: {
        httpOnly: true,
        // response_mode=query (set on the AzureAD provider above) means the OAuth
        // callback returns via a top-level GET redirect, which SameSite=Lax covers.
        // SameSite=None unnecessarily widens these check cookies to cross-site iframes
        // during the 15-minute PKCE window.
        sameSite: 'lax',
        path: '/',
        secure: isProduction,
        maxAge: 60 * 15, // 15 minutes
      },
    },
    state: {
      name: authCookieConfig.state,
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: isProduction,
        maxAge: 60 * 15, // 15 minutes
      },
    },
    nonce: {
      name: authCookieConfig.nonce,
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: isProduction,
        maxAge: 60 * 15, // 15 minutes — bound the OAuth flow window
      },
    },
  },
  providers,
  callbacks: {
    async jwt({ token, account, user, trigger }) {
      
      try {
        // Initial sign in - account is present only on first jwt() call after OAuth callback
        if (account) {
          const configured = configuredAuthBindings.get(account.provider)
          if (!configured || typeof account.id_token !== 'string') return null
          const verifiedClaims = await verifyEntraIdentity(account.id_token, configured.clientId, configured.tenantId)
          const emailTrusted = isEmailTrusted(verifiedClaims)
          const authBinding = {
            ...configured,
            accountTenantId: String(verifiedClaims.tid).toLowerCase(),
            issuer: verifiedClaims.iss,
            subject: verifiedClaims.sub,
            objectId: String(verifiedClaims.oid).toLowerCase(),
            ...(emailTrusted ? {} : { emailTrusted: false }),
          }
          if (!hasCurrentSessionAuthBinding({ authProvider: account.provider, authBinding })) return null
          token.authBinding = authBinding
          
          const a = account as Record<string, unknown>
          
          logger.debug('[auth][jwt] Initial sign-in callback', { provider: account.provider })
          
          // Extract tokens from account
          if (typeof a.access_token === 'string') token.accessToken = a.access_token
          if (typeof a.id_token === 'string') token.idToken = a.id_token
          if (typeof a.refresh_token === 'string') token.refreshToken = a.refresh_token
          token.authProvider = typeof account.provider === 'string' ? account.provider : 'azure-ad'
          
          
          // Generate jti now for initial sign-in so encode() can use it
          if (!token.jti) {
            const { randomUUID } = await import('crypto')
            token.jti = randomUUID()
          }
          
          // Set expiration time
          if (typeof a.expires_at === 'number') {
            token.expiresAt = a.expires_at * 1000
          } else if (typeof a.expires_in === 'number') {
            token.expiresAt = Date.now() + (a.expires_in * 1000)
          } else {
            token.expiresAt = Date.now() + (3600 * 1000) // 1 hour default
          }
          
          // Extract user profile
          // Merge Entra claims from both account.profile (NextAuth's mapped view) and the raw
          // id_token payload. Some claims (wids, groups, roles) live on the id_token but may
          // not be surfaced onto account.profile depending on the provider mapping.
          const profile: Record<string, unknown> = verifiedClaims
          if (typeof profile.email !== 'string' && typeof profile.preferred_username === 'string') {
            profile.email = profile.preferred_username
          }
          if (typeof profile.email === 'string') token.email = profile.email
          if (typeof profile.name === 'string') token.name = profile.name
          const appRoles = Array.isArray(profile.roles)
            ? (profile.roles as unknown[]).filter((r): r is string => typeof r === 'string')
            : undefined
          const directoryRoles = Array.isArray(profile.wids)
            ? (profile.wids as unknown[]).filter((w): w is string => typeof w === 'string')
            : undefined
          const groups = Array.isArray(profile.groups)
            ? (profile.groups as unknown[]).filter((g): g is string => typeof g === 'string')
            : undefined
          token.role = resolveRoleFromClaims({
            email: typeof profile.email === 'string' ? profile.email : undefined,
            appRoles,
            directoryRoles,
            groups,
            tenantId: authBinding.accountTenantId,
            objectId: authBinding.objectId,
            emailTrusted,
          })
          const navScopes = resolveNavScopesFromClaims({ appRoles, directoryRoles })
          token.navScopes = encodeNavScopes(navScopes)
          logger.debug('[auth][jwt] Resolved portal role=%s', token.role)
          logger.debug(
            '[auth][jwt] Resolved nav scopes=%s',
            navScopes === null ? 'unrestricted' : navScopes.join(',') || 'none',
          )
          
          // Return token WITH tokens - encode() will store them server-side
          return token
        }

        // Subsequent calls - no account present
        if (isSyntheticAuthSession(token)) return token
        if (!hasCurrentSessionAuthBinding(token)) return null
        // Check if we have tokens in memory (from decode or previous jwt call)
        const hasTokens = !!(token.accessToken || token.idToken || token.refreshToken)
        
        if (!hasTokens && token.jti) {
          // No tokens in memory - retrieve from store using jti
          const storedTokens = await tokenStore.get(token.jti as string)
          
          if (storedTokens) {
            if (storedTokens.authProvider !== token.authProvider
              || JSON.stringify(storedTokens.authBinding) !== JSON.stringify(token.authBinding)) return null
            token.accessToken = storedTokens.accessToken
            token.idToken = storedTokens.idToken
            token.refreshToken = storedTokens.refreshToken
            token.expiresAt = storedTokens.expiresAt
            token.authProvider = storedTokens.authProvider
          } else {
            // Tokens missing from store (e.g., dev server restart, Redis connection issue).
            // Throttle this log per-jti so SessionProvider polling doesn't spam the console
            // with the same message every 2 minutes / on every window focus / per useSession() caller.
            const jti = String(token.jti)
            const now = Date.now()
            const lastLogged = tokensLostLogThrottle.get(jti) ?? 0
            if (now - lastLogged > TOKENS_LOST_LOG_THROTTLE_MS) {
              tokensLostLogThrottle.set(jti, now)
              const isDev = process.env.NODE_ENV === 'development'
              const hint = isDev ? ' (dev server restart)' : ''
              // Expected after token expiry or a restart; the client re-authenticates, so this is not a warning.
              logger.info(`[auth] Tokens missing from store${hint} - session unrecoverable, user must sign in again.`)
            }

            // Opportunistic cleanup so the map doesn't grow unbounded.
            if (tokensLostLogThrottle.size > 1000) {
              for (const [key, ts] of tokensLostLogThrottle) {
                if (now - ts > TOKENS_LOST_LOG_THROTTLE_MS) tokensLostLogThrottle.delete(key)
              }
            }

            // Return error to invalidate the session and force re-authentication
            return { ...token, error: 'TokensLostError' }
          }
        }

        // Check if token is expired
        const isExpired = typeof token.expiresAt === 'number' && Date.now() >= token.expiresAt
        
        if (isExpired && token.refreshToken) {
          // Token expired - attempt refresh
          const refreshedToken = await refreshAccessToken(token)
          
          if (refreshedToken.error) {
            if (token.jti) await tokenStore.delete(token.jti as string)
            return { ...token, error: 'RefreshAccessTokenError' }
          }
          
          return refreshedToken
        }
        
        // Token valid - return as-is
        return token
      } catch (error) {
        console.error('[JWT Callback] Error:', error)
        throw error
      }
    },
    async session({ session, token }) {
      // DO NOT pass tokens to client session - they're too large and cause 431 errors
      // Tokens are stored in JWT and accessed server-side via auth() function
      
      // If JWT callback returned null (no tokens), session will be undefined
      // If token has an error (refresh failed), clear session
      if (token.error || (!isSyntheticAuthSession(token) && !hasCurrentSessionAuthBinding(token))) {
        // Return a session without a user and with error set so clients can
        // detect the failure and force re-authentication.
        return { ...session, user: undefined, authProvider: undefined, error: String(token.error || 'SessionConfigurationChanged') }
      }
      
      session.authProvider = token.authBinding?.provider

      // Only pass safe provider and user metadata to the session.
      // Default to 'viewer' (least privilege) if token.role is missing or invalid.
      // Defaulting to admin here would silently escalate any session where the JWT
      // round-trip lost the role claim (refresh, alt provider, synthetic auth).
      if (session.user) {
        session.user.tenantId = token.authBinding?.accountTenantId
        session.user.accountId = token.authBinding?.subject
        session.user.objectId = token.authBinding?.objectId
        session.user.emailTrusted = token.authBinding?.emailTrusted
        const raw = token.role
        session.user.role = raw === 'admin' || raw === 'operator' || raw === 'viewer' ? raw : 'viewer'

        // Workload nav visibility. A missing/undecodable value means unrestricted,
        // which keeps the portal usable when the token carries no `wids` claim.
        const scopes = decodeNavScopes(token.navScopes)
        session.user.navScopes = scopes === null ? undefined : scopes
      }
      
      return session
    },
    async redirect({ url, baseUrl }) {
      // When running in a container (Azure App Service), NextAuth may derive baseUrl from
      // the internal container hostname + port (e.g. https://7391b8efe853:8080) rather than
      // the public-facing URL. Enforce the configured canonical origin when available.
      // Fallback chain: AUTH_URL → NEXTAUTH_URL → WEBSITE_HOSTNAME (Azure App Service auto-var) → baseUrl
      const websiteHostname = process.env.WEBSITE_HOSTNAME
      const canonicalBase = (
        process.env.AUTH_URL ||
        process.env.NEXTAUTH_URL ||
        (websiteHostname ? `https://${websiteHostname}` : null) ||
        baseUrl
      ).replace(/\/$/, '')

      // Keep callback query parameters out of logs. They can contain OAuth state or
      // application-specific data even though the redirect target is validated below.
      const redirectKind = url.startsWith('/') ? 'relative' : 'absolute'
      logger.debug('[auth][redirect] kind=%s canonicalOrigin=%s', redirectKind, new URL(canonicalBase).origin)

      // Relative paths → rewrite to canonical origin
      if (url.startsWith('/')) {
        return `${canonicalBase}${url}`
      }

      try {
        const parsed = new URL(url)
        const canonical = new URL(canonicalBase)
        const detected = new URL(baseUrl)

        // If the URL uses the canonical origin, pass through unchanged
        if (parsed.origin === canonical.origin) return url

        // If the URL uses the auto-detected (possibly internal) origin, rewrite to canonical
        if (parsed.origin === detected.origin) {
          return `${canonical.origin}${parsed.pathname}${parsed.search}`
        }

        // External URL that isn't the canonical origin → redirect to home
        return canonicalBase
      } catch {
        return canonicalBase
      }
    },
  },
  events: {
    async signOut(message) {
      // Clean up stored tokens when user signs out
      const token = 'token' in message ? message.token : null
      if (token?.jti) {
        await tokenStore.delete(token.jti as string)
      }
    },
    async signIn({ user, account }) {
      // Log successful sign-in so App Service logs show the OAuth flow completed
      logger.debug('[auth][event:signIn] OAuth flow completed', {
        provider: account?.provider,
        userId: user?.id?.slice(0, 8),
        hasAccessToken: !!(account as Record<string, unknown>)?.access_token,
        hasRefreshToken: !!(account as Record<string, unknown>)?.refresh_token,
      })
    }
  }
})

export const { auth, handlers, signIn, signOut } = nextAuthResult
