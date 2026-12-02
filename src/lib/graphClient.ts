// Azure authentication utility for API routes
import { ConfidentialClientApplication } from '@azure/msal-node';
import { recordCall } from '@/lib/diagnosticsStore'
import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError, type DelegatedAuthReason } from '@/lib/auth/errors'
import { dataverseConsentDetail } from '@/lib/auth/consentGuidance'
import { extractIdentityFromJwt, logTokenIssued } from '@/lib/auth/tokenAudit'
import { resolveScopes, type DelegatedScopeKey } from '@/lib/auth/scopeMap'
import { getServerTokens } from '@/lib/getServerToken'
import { collectGraphPages, type PagedCollection } from '@/lib/graphPagination'
import { acquireTokenByRefreshTokenCached } from '@/lib/delegatedTokenCache'
import { getDelegatedCca } from '@/lib/delegatedCca'

// Centralized AAD/MSAL error patterns. See:
// https://learn.microsoft.com/azure/active-directory/develop/reference-aadsts-error-codes
const CONSENT_REQUIRED_PATTERN = /consent_required|interaction_required|AADSTS65001|AADSTS50076/i
const INVALID_GRANT_PATTERN = /invalid_grant|AADSTS50173/i

/**
 * Client IDs this app can legitimately receive OBO assertions for. Kept in sync
 * with the provider config in `src/lib/auth.ts`.
 */
function ownClientIds(): string[] {
  return [
    process.env.AUTH_MICROSOFT_ENTRA_ID_ID,
    process.env.AUTH_AZURE_AD_CLIENT_ID,
    process.env.AZURE_CLIENT_ID,
    process.env.AZURE_DEVOPS_CLIENT_ID,
  ].filter((v): v is string => Boolean(v))
}

/**
 * The OBO flow requires an assertion that was issued **to this app registration**.
 * The interactive sign-in here only requests Microsoft Graph scopes, so the stored
 * session access token has `aud=https://graph.microsoft.com`. Entra signs first-party
 * resource tokens with a key it will not validate on our behalf and rejects the
 * exchange with `AADSTS50013: Assertion failed signature validation`.
 *
 * Skipping the exchange in that case avoids a guaranteed-failing round trip and the
 * misleading error it logs, so callers surface the real cause (usually missing
 * consent for the target resource) instead.
 *
 * Returns `true` when the audience is unknown or unverifiable, so Entra — not this
 * heuristic — remains the authority on borderline cases.
 */
function isUsableOboAssertion(accessToken: string | null | undefined): boolean {
  if (!accessToken) return false
  const ownIds = ownClientIds()
  if (ownIds.length === 0) return true
  try {
    const parts = accessToken.split('.')
    if (parts.length !== 3) return true
    const { aud } = JSON.parse(Buffer.from(parts[1], 'base64').toString()) as { aud?: string }
    if (!aud) return true
    return ownIds.some((id) => aud === id || aud === `api://${id}`)
  } catch {
    return true
  }
}

// Interfaces
interface TokenResponse {
  access_token: string
  [key: string]: unknown
}

interface GetGraphDelegatedTokenParams {
  userAccessToken?: string
  userIdToken?: string
  refreshToken?: string
  /** Skip the short-lived refresh-token result cache, e.g. after the provider rejected a token. */
  forceRefresh?: boolean
}

export class GraphResponseParseError extends Error {
  readonly statusCode = 502

  constructor(readonly upstreamStatus: number) {
    super('Microsoft Graph returned an invalid JSON response')
    this.name = 'GraphResponseParseError'
  }
}

interface GraphApiBuilder {
  query(params: Record<string, string | number | boolean>): GraphApiBuilder
  select(fields: string): GraphApiBuilder
  expand(fields: string): GraphApiBuilder
  top(count: number): GraphApiBuilder
  filter(filterStr: string): GraphApiBuilder
  orderby(orderStr: string): GraphApiBuilder
  header(name: string, value: string): GraphApiBuilder
  version(ver: string): GraphApiBuilder
  /**
   * Overrides the per-request timeout (default 30s). Raise it for endpoints
   * that are legitimately slow — e.g. `/auditLogs/signIns`, which queries a
   * large append-only store and regularly needs more than 30s on big tenants.
   */
  timeout(ms: number): GraphApiBuilder
  /**
   * Caps the *cumulative* time this request may spend sleeping between retries.
   * Without it a throttled call can sit through 4 × `Retry-After: 30`, which
   * outlives the route's `maxDuration` and the browser's patience while adding
   * more pressure to an already-throttled tenant. When the budget would be
   * exceeded the client stops retrying and throws the upstream error (429/504)
   * so the caller can surface `Retry-After` instead of hanging.
   */
  retryBudget(ms: number): GraphApiBuilder
  /** Send exactly once, including on 401. Use when a write must not be replayed. */
  noRetry(): GraphApiBuilder
  buildUrl(): string
  // Return type is generic: callers that know the response shape should provide T
  // (e.g. .get<ODataCollection<User>>()). The `any` default keeps backward-compatibility
  // with callers that rely on structural typing from the Graph endpoint shape.
  // This matches the official @microsoft/microsoft-graph-client SDK pattern.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get<T = any>(): Promise<T>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  post<T = any>(data: unknown): Promise<T>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  patch<T = any>(data: unknown): Promise<T>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  put<T = any>(data: unknown): Promise<T>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  delete<T = any>(): Promise<T>
}

interface GraphClient {
  api(endpoint: string): GraphApiBuilder
}

let cca: ConfidentialClientApplication | undefined;

function getCca(): ConfidentialClientApplication {
  if (!cca) {
    const clientId = process.env.AZURE_CLIENT_ID;
    const clientSecret = process.env.AZURE_CLIENT_SECRET;
    const tenantId = process.env.AZURE_TENANT_ID;

    if (!clientId || !clientSecret || !tenantId) {
      throw new Error(
        'Missing required Azure credentials. Ensure AZURE_CLIENT_ID, AZURE_CLIENT_SECRET, and AZURE_TENANT_ID are set in environment variables.'
      );
    }

    cca = new ConfidentialClientApplication({
      auth: {
        clientId,
        clientSecret,
        authority: `https://login.microsoftonline.com/${tenantId}`,
      },
    });
  }
  return cca;
}

export async function acquireTokenByRefreshToken(
  refreshToken: string,
  scopes: string[],
  options: { forceRefresh?: boolean } = {},
): Promise<string> {
  if (!refreshToken) throw new Error('Missing refresh token');
  const app = await getDelegatedCca();
  const result = await acquireTokenByRefreshTokenCached(app, { refreshToken, scopes }, options);
  if (!result?.accessToken) throw new Error('Failed to acquire token with refresh token');
  return result.accessToken;
}

/**
 * Validates if a JWT token is expired
 * @param token - JWT token to validate
 * @returns true if token is valid (not expired), false otherwise
 */
function isTokenValid(token: string): boolean {
  if (!token || typeof token !== 'string') return false;
  
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    
    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString()) as { exp?: number };
    if (!payload.exp) return false;
    
    // Check if token expires in more than 5 minutes (300 seconds buffer)
    const expiresAt = payload.exp * 1000;
    const now = Date.now();
    const bufferMs = 5 * 60 * 1000;
    
    return expiresAt > (now + bufferMs);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.warn('[Token Validation] Failed to decode token:', errorMessage);
    return false;
  }
}

export async function getGraphDelegatedToken({ userAccessToken, userIdToken, refreshToken, forceRefresh }: GetGraphDelegatedTokenParams): Promise<string> {
  const { assertHomeTenantGraphScope } = await import('@/lib/tenants/graphScope')
  await assertHomeTenantGraphScope()
  // Microsoft Graph Reports API requires delegated permissions (user context)
  // Reference: https://learn.microsoft.com/en-us/graph/api/resources/report
  // Use .default scope for the resource
  const scopes = ['https://graph.microsoft.com/.default'];
  const app = await getDelegatedCca();
  const identity = extractIdentityFromJwt(userAccessToken ?? userIdToken);
  
  // Priority 1: If we have a refresh token, use it (most reliable for expired tokens)
  if (refreshToken) {
    try {
      const newToken = await acquireTokenByRefreshToken(refreshToken, scopes, { forceRefresh });
      logTokenIssued({ tokenType: 'delegated', resource: 'graph', scopes, success: true, ...identity });
      return newToken;
    } catch (refreshError) {
      const errorMessage = refreshError instanceof Error ? refreshError.message : 'Unknown error';
      console.warn('[getGraphDelegatedToken] Refresh token flow failed:', errorMessage);
      // Continue to other methods
    }
  }
  
  // Priority 2: Try OBO with access token if valid
  if (userAccessToken && isTokenValid(userAccessToken)) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userAccessToken, scopes });
      if (res?.accessToken) {
        logTokenIssued({ tokenType: 'delegated', resource: 'graph', scopes, success: true, ...identity });
        return res.accessToken;
      }
    } catch (oboError) {
      const errorMessage = oboError instanceof Error ? oboError.message : 'Unknown error';
      console.warn('[getGraphDelegatedToken] OBO with access token failed:', errorMessage);
      if (CONSENT_REQUIRED_PATTERN.test(errorMessage)) {
        logTokenIssued({ tokenType: 'delegated', resource: 'graph', scopes, success: false, failureCode: 'consent_required', ...identity });
        throw new DelegatedAuthRequiredError('consent_required', errorMessage);
      }
      if (INVALID_GRANT_PATTERN.test(errorMessage)) {
        logTokenIssued({ tokenType: 'delegated', resource: 'graph', scopes, success: false, failureCode: 'invalid_grant', ...identity });
        throw new DelegatedAuthRequiredError('invalid_grant', errorMessage);
      }
    }
  }
  
  // Priority 3: Try OBO with id token if valid
  if (userIdToken && isTokenValid(userIdToken)) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: userIdToken, scopes });
      if (res?.accessToken) {
        logTokenIssued({ tokenType: 'delegated', resource: 'graph', scopes, success: true, ...identity });
        return res.accessToken;
      }
    } catch (oboError) {
      const errorMessage = oboError instanceof Error ? oboError.message : 'Unknown error';
      console.warn('[getGraphDelegatedToken] OBO with id token failed:', errorMessage);
    }
  }
  
  // If tokens are expired and no refresh token available, throw specific error
  const accessExpired = userAccessToken && !isTokenValid(userAccessToken);
  const idExpired = userIdToken && !isTokenValid(userIdToken);
  
  let reason: DelegatedAuthReason = 'obo_failed';
  if ((accessExpired || idExpired) && !refreshToken) reason = 'token_expired';
  else if (!userAccessToken && !userIdToken && !refreshToken) reason = 'no_user_token';
  
  logTokenIssued({ tokenType: 'delegated', resource: 'graph', scopes, success: false, failureCode: reason, ...identity });
  throw new DelegatedAuthRequiredError(
    reason,
    reason === 'token_expired'
      ? 'Tokens expired and no refresh token available. Please sign in again.'
      : 'Unable to get Graph delegated token. No valid tokens available.'
  );
}

/**
 * @deprecated App-only (client-credentials). Use {@link getAzureTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getAzureToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID
  const clientId = process.env.AZURE_CLIENT_ID
  const clientSecret = process.env.AZURE_CLIENT_SECRET

  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials: AZURE_TENANT_ID, AZURE_CLIENT_ID, or AZURE_CLIENT_SECRET')
  }

  try {
    // Not routed through the response cache: an OAuth access token is a bearer
    // credential and must never be written to the shared (Redis) store.
    return await (async () => {
      const tokenRes = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          scope: 'https://management.azure.com/.default',
          grant_type: 'client_credentials',
        }),
      })

      if (!tokenRes.ok) {
        const errorText = await tokenRes.text()
        throw new Error(`Failed to get Azure token: ${errorText}`)
      }

      const { access_token } = await tokenRes.json() as TokenResponse
      return access_token
    })()
  } catch (error) {
    console.error('Error getting Azure token:', error)
    throw error
  }
}

export async function getGraphToken(): Promise<string> {
  // Use MSAL acquireTokenByClientCredential — it validates expiry before
  // returning a cached token and never serves a stale/expired token the way
  // Next.js unstable_cache (stale-while-revalidate) can.
  try {
    const app = getCca()
    const result = await app.acquireTokenByClientCredential({
      scopes: ['https://graph.microsoft.com/.default'],
    })
    if (!result?.accessToken) throw new Error('MSAL returned no access token for Graph')
    logTokenIssued({
      tokenType: 'app-only',
      resource: 'graph',
      scopes: ['https://graph.microsoft.com/.default'],
      success: true,
    })
    return result.accessToken
  } catch (error) {
    console.error('Error getting Graph token:', error)
    throw error
  }
}

/**
 * Acquires a Graph token using the Exchange-permissioned app registration
 * (DATAVERSE_CLIENT_ID / DATAVERSE_CLIENT_SECRET).  Falls back to the
 * primary Graph token when those env vars are absent.
 */
/**
 * @deprecated App-only (client-credentials). Use {@link getExchangeTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getExchangeToken(): Promise<string> {
  const tenantId     = process.env.DATAVERSE_TENANT_ID     ?? process.env.AZURE_TENANT_ID
  const clientId     = process.env.DATAVERSE_CLIENT_ID     ?? process.env.AZURE_CLIENT_ID
  const clientSecret = process.env.DATAVERSE_CLIENT_SECRET ?? process.env.AZURE_CLIENT_SECRET

  if (!tenantId || !clientId || !clientSecret) {
    return getGraphToken()
  }

  try {
    return await (async () => {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 30_000)

      let tokenRes: Response
      try {
        tokenRes = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            scope: 'https://graph.microsoft.com/.default',
            grant_type: 'client_credentials',
          }),
          signal: controller.signal,
        })
      } catch (fetchError) {
        if (fetchError instanceof Error && fetchError.name === 'AbortError') {
          throw new Error('Exchange token request timed out.')
        }
        throw fetchError
      } finally {
        clearTimeout(timeout)
      }

      if (!tokenRes.ok) {
        const errorText = await tokenRes.text()
        throw new Error(`Failed to get Exchange token: ${errorText}`)
      }

      const { access_token } = await tokenRes.json() as TokenResponse
      return access_token
    })()
  } catch (error) {
    console.error('Error getting Exchange token:', error)
    throw error
  }
}

/**
 * Internal helper that builds a Graph client around a token-acquisition function.
 * Used by both `getGraphClient` (app-only) and `getDelegatedGraphClient` (OBO/delegated).
 *
 * @param initialToken - The first bearer token to use
 * @param useBeta - Whether to default to the beta endpoint
 * @param refreshToken - Async function called on 401 to obtain a fresh token
 * @param label - Short label used in log messages for debugging
 */
export function buildGraphClient(
  initialToken: string,
  useBeta: boolean,
  refreshToken: () => Promise<string>,
  label: string = 'graphClient'
): GraphClient {
  let token = initialToken

  const DEFAULT_TIMEOUT_MS = 30_000

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  async function doFetch(
    url: string,
    options: RequestInit = {},
    attempt: number = 1,
    timeoutMs: number = DEFAULT_TIMEOUT_MS,
    retryDeadlineAt: number | null = null,
    allowRetries: boolean = true,
  ): Promise<unknown> {
    // Honor an opt-in retry budget: once sleeping `delay` would push us past
    // the deadline, give up and let the caller see the upstream status.
    const withinRetryBudget = (delay: number) =>
      retryDeadlineAt === null || Date.now() + delay <= retryDeadlineAt

    const method = (options.method ?? 'GET').toUpperCase()
    const t0 = Date.now()
    let status: number | null = null

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

    let response: Response
    try {
      response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        // Node's fetch defaults Accept-Language to "*", which some Graph
        // workloads (PIM schedule APIs) reject with CultureNotFoundException.
        'Accept-Language': 'en-US',
        ...(options.headers || {})
      }
    })
    } catch (err) {
      recordCall({ url, method, status: null, durationMs: Date.now() - t0, error: err instanceof Error ? err.message : String(err) })
      if (err instanceof Error && err.name === 'AbortError') {
        const timeoutError = new Error(
          `Graph API request timed out after ${timeoutMs >= 1000 ? `${timeoutMs / 1000}s` : `${timeoutMs}ms`}: ${url}`
        ) as Error & { statusCode?: number; code?: string }
        // 504 so callers and `toClientError` surface a gateway timeout rather
        // than a generic 500 — the request may well succeed on retry.
        timeoutError.statusCode = 504
        timeoutError.code = 'GraphRequestTimeout'
        throw timeoutError
      }
      throw err
    } finally {
      clearTimeout(timeoutId)
    }

    status = response.status
    // Record after we have the status (before retries so each attempt is visible)
    recordCall({ url, method, status, durationMs: Date.now() - t0 })

    // Retry transient gateway/service failures.
    if (allowRetries && [408, 502, 503, 504].includes(response.status) && attempt < 5) {
      const retryAfterHeader = response.headers.get('Retry-After')
      const retryAfterMs = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) * 1000 : NaN
      const backoffMs = Math.min(500 * Math.pow(2, attempt - 1), 8000)
      const delay = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : backoffMs

      if (withinRetryBudget(delay)) {
        console.warn(`Graph API transient ${response.status}, retrying after ${delay}ms (attempt ${attempt + 1}/5)`)
        await sleep(delay)
        return doFetch(url, options, attempt + 1, timeoutMs, retryDeadlineAt, allowRetries)
      }
      console.warn(`Graph API transient ${response.status}, retry budget exhausted — failing fast`)
    }

    // On 401 (expired/invalid token), refresh and retry once
    if (allowRetries && response.status === 401 && attempt === 1) {
      console.warn(`[${label}] 401 received — refreshing token and retrying`)
      try {
        token = await refreshToken()
      } catch {
        // If token refresh fails, fall through to throw the original 401 error
      }
      return doFetch(url, options, attempt + 1, timeoutMs, retryDeadlineAt, allowRetries)
    }

    // Handle 429 Too Many Requests with retry
    if (allowRetries && response.status === 429 && attempt < 5) {
      // Check for Retry-After header (in seconds)
      const retryAfter = response.headers.get('Retry-After')
      const delay = retryAfter 
        ? parseInt(retryAfter) * 1000 
        : Math.min(1000 * Math.pow(2, attempt), 32000) // Exponential backoff: 1s, 2s, 4s, 8s, 16s, max 32s

      if (withinRetryBudget(delay)) {
        console.warn(`Graph API throttled (429), retrying after ${delay}ms (attempt ${attempt + 1}/5)`)
        await sleep(delay)
        return doFetch(url, options, attempt + 1, timeoutMs, retryDeadlineAt, allowRetries)
      }
      console.warn(`Graph API throttled (429), retry budget exhausted — failing fast so the caller can surface Retry-After`)
    }

    if (!response.ok) {
      const errorText = await response.text()
      const err = new Error(`Graph API error: ${response.status} - ${errorText}`) as Error & { statusCode?: number; body?: string; retryAfterSeconds?: number }
      // Attach metadata similar to GraphError for upstream logging usage
      err.statusCode = response.status
      try { err.body = errorText } catch { /* ignore */ }
      // Surface Retry-After so callers can echo it to the browser instead of
      // collapsing a 429 into an opaque 500.
      const retryAfterSeconds = Number.parseInt(response.headers.get('Retry-After') ?? '', 10)
      if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
        err.retryAfterSeconds = retryAfterSeconds
      }
      throw err
    }
    
    // Handle empty responses (e.g., 204 No Content from DELETE operations)
    if (response.status === 204 || response.headers.get('content-length') === '0') {
      return null
    }
    
    // Check if response has JSON content
    const contentType = response.headers.get('content-type')
    if (contentType && contentType.includes('application/json')) {
      try {
        return await response.json()
      } catch {
        // Preserve the received success status so writes remain distinguishable
        // from a network failure with an unknown provider outcome.
        throw new GraphResponseParseError(response.status)
      }
    }
    
    // For non-JSON responses, return the text
    return response.text()
  }

  return {
    api: (endpoint: string): GraphApiBuilder => {
      let baseUrl = useBeta ? 'https://graph.microsoft.com/beta' : 'https://graph.microsoft.com/v1.0'
      let queryParams: Record<string, string | number | boolean | null | undefined> = {}
      const headers: Record<string, string> = {}
      let timeoutMs = DEFAULT_TIMEOUT_MS
      let retryBudgetMs: number | null = null
      let allowRetries = true
      const retryDeadline = () => (retryBudgetMs === null ? null : Date.now() + retryBudgetMs)
      return {
        query(params) { queryParams = { ...queryParams, ...params }; return this },
        select(fields) { queryParams.$select = fields; return this },
        expand(fields) { queryParams.$expand = fields; return this },
        top(count) { queryParams.$top = count; return this },
        filter(filterStr) { queryParams.$filter = filterStr; return this },
        orderby(orderStr) { queryParams.$orderby = orderStr; return this },
        header(name, value) { headers[name] = value; return this },
        timeout(ms) { if (Number.isFinite(ms) && ms > 0) timeoutMs = ms; return this },
        retryBudget(ms) { if (Number.isFinite(ms) && ms >= 0) retryBudgetMs = ms; return this },
        noRetry() { allowRetries = false; return this },
        version(ver) { 
          baseUrl = ver === 'beta' ? 'https://graph.microsoft.com/beta' : 'https://graph.microsoft.com/v1.0'
          return this 
        },
        buildUrl() {
          // Rebuild URL with potentially updated baseUrl
          const rawPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
          const queryStart = rawPath.indexOf('?')
          const path = queryStart === -1 ? rawPath : rawPath.slice(0, queryStart)
          const qp = new URLSearchParams()
          Object.entries(queryParams).forEach(([k, v]) => {
            if (v !== undefined && v !== null) qp.append(k, String(v))
          })
          // An endpoint may carry its own query string (e.g. `$filter`); builder
          // parameters join it with `&` and replace any same-named parameter so
          // Graph never receives a second `?` or a duplicated OData option.
          const inline = queryStart === -1
            ? []
            : rawPath.slice(queryStart + 1).split('&').filter((part) => {
                if (!part) return false
                const rawKey = part.split('=', 1)[0] ?? ''
                let key = rawKey
                try { key = decodeURIComponent(rawKey) } catch { /* keep raw key */ }
                return !qp.has(key)
              })
          const query = [...inline, ...(qp.size ? [qp.toString()] : [])].join('&')
          return query ? `${baseUrl}${path}?${query}` : `${baseUrl}${path}`
        },
        // The casts below are justified: doFetch returns `unknown` (raw JSON),
        // and the caller's generic type parameter T is their contract on the shape.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async get<T = any>() { return doFetch(this.buildUrl(), { headers }, 1, timeoutMs, retryDeadline(), allowRetries) as Promise<T> },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async post<T = any>(data: unknown) { return doFetch(this.buildUrl(), { method: 'POST', body: JSON.stringify(data), headers }, 1, timeoutMs, retryDeadline(), allowRetries) as Promise<T> },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async patch<T = any>(data: unknown) { return doFetch(this.buildUrl(), { method: 'PATCH', body: JSON.stringify(data), headers }, 1, timeoutMs, retryDeadline(), allowRetries) as Promise<T> },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async put<T = any>(data: unknown) { return doFetch(this.buildUrl(), { method: 'PUT', body: JSON.stringify(data), headers }, 1, timeoutMs, retryDeadline(), allowRetries) as Promise<T> },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async delete<T = any>() { return doFetch(this.buildUrl(), { method: 'DELETE', headers }, 1, timeoutMs, retryDeadline(), allowRetries) as Promise<T> }
      }
    }
  }
}

/**
 * @deprecated Prefer {@link getGraphClientForUser} for any user-triggered
 * route, or {@link getGraphClientAsApp} for clearly-named app-only
 * background jobs. This function will be removed once the OBO migration is
 * complete — see `docs/DELEGATED-AUTH-MIGRATION.md`.
 *
 * Returns a Graph client authenticated with **app-only / client-credentials**
 * — every request runs as the service principal. That is rarely what
 * user-facing routes want.
 */
export async function getGraphClient(useBeta: boolean = false): Promise<GraphClient> {
  try {
    const token = await getGraphToken()
    return buildGraphClient(token, useBeta, getGraphToken, 'graphClient')
  } catch (error) {
    console.error('Error creating Graph client:', error)
    throw error
  }
}

/**
 * Explicit alias for {@link getGraphClient} that signals the caller is
 * deliberately using app-only/client-credentials. Use this from declared
 * background jobs in `src/jobs/**` or files that export
 * `APP_ONLY_JUSTIFICATION`. Prefer {@link import('@/lib/auth/appOnly').getAppOnlyGraphClient},
 * which adds telemetry.
 */
export async function getGraphClientAsApp(useBeta: boolean = false): Promise<GraphClient> {
  return getGraphClient(useBeta)
}

/**
 * Returns a Graph client authenticated **as the signed-in user** (OBO).
 *
 * This is the default for any user-triggered API route. Reads/writes execute
 * with the user's delegated permissions, so Entra RBAC is enforced and the
 * audit log attributes the action to the real user.
 *
 * @throws {DelegatedAuthRequiredError} when no usable user token is available
 * (no session, expired tokens with no refresh token, or `consent_required`
 * from MSAL). Route handlers should turn this into a 401 with body
 * `{ error: 'reauth_required', reason }` so the UI can step up.
 */
export async function getGraphClientForUser(opts: { useBeta?: boolean } = {}): Promise<GraphClient> {
  const { useBeta = false } = opts
  const tokens = await getServerTokens()
  if (!tokens.accessToken && !tokens.idToken && !tokens.refreshToken) {
    throw new DelegatedAuthRequiredError('no_session', 'No user tokens available; sign in required.')
  }
  const fetchToken = (forceRefresh = false) => getGraphDelegatedToken({
    userAccessToken: tokens.accessToken ?? undefined,
    userIdToken: tokens.idToken ?? undefined,
    refreshToken: tokens.refreshToken ?? undefined,
    forceRefresh,
  })
  const token = await fetchToken()
  // The 401 retry must not reuse the cached token the provider just rejected.
  return buildGraphClient(token, useBeta, () => fetchToken(true), 'graphClientForUser')
}

/**
 * Acquire an Azure ARM token **on behalf of the signed-in user**.
 *
 * Use this from any user-triggered route under `/api/azure/**`,
 * `/api/governance/**`, advisor / cost / policy, etc. — Azure activity logs
 * will then attribute the operation to the real user, and Azure RBAC will be
 * enforced on top of the app-side RBAC check.
 */
export async function getAzureTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'armUserImpersonation'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'arm')
}

/**
 * Acquire an Exchange Online token **on behalf of the signed-in user**.
 *
 * Many mailbox operations are delegated-only on a security-policy basis; this
 * helper is the canonical way for user-triggered routes to call EWS / Graph
 * mailbox endpoints with `EWS.AccessAsUser.All`.
 */
export async function getExchangeTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'exchangeUserImpersonation'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'exchange')
}

/**
 * Acquire a Microsoft 365 Admin Center token **on behalf of the signed-in user**.
 *
 * This is used for the internal `admin.microsoft.com/fd/addins/api/*` endpoints
 * (e.g. Copilot agent management). The Admin Center UI surfaces these APIs and
 * they accept delegated tokens scoped to `https://admin.microsoft.com/.default`.
 *
 * NOTE: These admin-center APIs are undocumented internal APIs and may change
 * without notice. Caller routes MUST enforce admin RBAC in addition to the
 * tenant-side Global Admin / equivalent check the API does itself.
 */
export async function getAdminCenterTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'adminCenterDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'adminCenter')
}

/**
 * Acquire an Azure AI Foundry data-plane token **on behalf of the signed-in user**.
 *
 * The Foundry project data plane (`https://<account>.services.ai.azure.com/api/projects/<project>`)
 * authorizes with Azure RBAC on the Foundry resource, so a delegated token means the
 * signed-in admin's own role assignments (Azure AI User / Azure AI Developer) apply and
 * the Foundry activity log attributes the read to the real user — instead of the portal's
 * service principal, which usually holds no data-plane role at all.
 *
 * Falls back through refresh-token → OBO, mirroring {@link getAzureTokenForUser}.
 *
 * NOTE: `https://ai.azure.com` is only required for the Foundry *project* data
 * plane (`/api/projects/**`, `/openai/v1/**`). The classic Azure OpenAI routes
 * (`/openai/deployments/**`, `/openai/responses?api-version=…`) authenticate with
 * the Cognitive Services audience on every host, including `*.services.ai.azure.com`
 * — use {@link getCognitiveServicesTokenForUser} for those.
 */
export async function getAIFoundryTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'aiFoundryDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'aiFoundry')
}

/**
 * Generic delegated (on-behalf-of) token acquisition for a non-Graph resource.
 *
 * Tries the refresh-token flow first (works for any resource the app registration
 * has delegated consent for), then falls back to OBO against the session access
 * token. Throws {@link DelegatedAuthRequiredError} rather than silently escalating
 * to the app-only service principal.
 */
async function getDelegatedResourceToken(
  scopes: DelegatedScopeKey | readonly string[],
  resource: string,
): Promise<string> {
  const resolved = resolveScopes(scopes)
  const tokens = await getServerTokens()
  if (!tokens.accessToken && !tokens.idToken && !tokens.refreshToken) {
    throw new DelegatedAuthRequiredError('no_session', `No user tokens available for ${resource} call.`)
  }
  const app = await getDelegatedCca()
  const identity = extractIdentityFromJwt(tokens.accessToken ?? tokens.idToken)

  if (tokens.refreshToken) {
    try {
      const result = await acquireTokenByRefreshTokenCached(app, { refreshToken: tokens.refreshToken, scopes: resolved })
      if (result?.accessToken) {
        logTokenIssued({ tokenType: 'delegated', resource, scopes: resolved, success: true, ...identity })
        return result.accessToken
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (CONSENT_REQUIRED_PATTERN.test(msg)) {
        logTokenIssued({ tokenType: 'delegated', resource, scopes: resolved, success: false, failureCode: 'consent_required', ...identity })
        throw new DelegatedAuthRequiredError('consent_required', msg, resolved)
      }
      console.warn(`[getDelegatedResourceToken:${resource}] refresh-token flow failed:`, msg)
    }
  }
  if (tokens.accessToken && isUsableOboAssertion(tokens.accessToken)) {
    try {
      const res = await app.acquireTokenOnBehalfOf({ oboAssertion: tokens.accessToken, scopes: resolved })
      if (res?.accessToken) {
        logTokenIssued({ tokenType: 'delegated', resource, scopes: resolved, success: true, ...identity })
        return res.accessToken
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (CONSENT_REQUIRED_PATTERN.test(msg)) {
        logTokenIssued({ tokenType: 'delegated', resource, scopes: resolved, success: false, failureCode: 'consent_required', ...identity })
        throw new DelegatedAuthRequiredError('consent_required', msg, resolved)
      }
      console.warn(`[getDelegatedResourceToken:${resource}] OBO failed:`, msg)
    }
  }
  logTokenIssued({ tokenType: 'delegated', resource, scopes: resolved, success: false, failureCode: 'obo_failed', ...identity })
  throw new DelegatedAuthRequiredError('obo_failed', `Unable to acquire ${resource} token on behalf of user.`, resolved)
}

/**
 * Power Platform API (`api.powerplatform.com`) token **on behalf of the signed-in user**.
 *
 * Power Platform enforces its own admin roles (Power Platform Administrator,
 * environment admin, …) on the caller, so a delegated token means the portal can
 * never see more than the operator is entitled to.
 */
export async function getPowerPlatformTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'powerPlatformApiDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'powerPlatform')
}

/**
 * PowerApps Service token for BAP (`api.bap.microsoft.com`) calls on behalf of
 * the signed-in user. Microsoft-owned Power Platform clients use the
 * `service.powerapps.com` resource when calling the legacy BAP host.
 */
export async function getBapTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'bapDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'bap')
}

/** Power Apps service (`service.powerapps.com`) token **on behalf of the signed-in user**. */
export async function getPowerAppsTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'powerAppsDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'powerApps')
}

/**
 * Microsoft Work IQ token **on behalf of the signed-in user**.
 *
 * Work IQ does not support application-only tokens at all — every call must
 * carry a delegated token so the service can security-trim results to what the
 * signed-in user is already allowed to see. A token issued for the wrong
 * audience returns 401; missing admin consent for `WorkIQAgent.Ask` returns 403.
 */
export async function getWorkIqTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'workIqDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'workIq')
}

/**
 * Azure SRE Agent data-plane token **on behalf of the signed-in user**.
 *
 * The agent data plane (`/api/v1/threads/**` on the agent's own
 * `properties.agentEndpoint`) is authorized by Azure RBAC on the
 * `Microsoft.App/agents` resource, so a delegated token keeps the read scoped
 * to the operator's own role assignments instead of the portal's service
 * principal. The audience is `https://azuresre.dev`, which is *not* ARM — an
 * ARM token is rejected here.
 *
 * Throws {@link DelegatedAuthRequiredError}, which `toClientError` maps to
 * `401 { error: 'reauth_required' }`.
 */
export async function getSreAgentTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'sreAgentDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'sreAgent')
}

/** Defender for Endpoint / XDR token **on behalf of the signed-in user**. */
export async function getDefenderTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'defenderDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'defender')
}

/** Exchange Online OWA (`outlook.office365.com/.default`) token on behalf of the signed-in user. */
export async function getExchangeOwaTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'exchangeDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'exchangeOwa')
}

/** Microsoft Purview Compliance Manager token on behalf of the signed-in user. */
export async function getPurviewComplianceTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'purviewComplianceDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'purviewCompliance')
}

/**
 * Microsoft Purview data governance token (`https://purview.azure.net`) on behalf
 * of the signed-in user. Purview applies the caller's own collection and Unified
 * Catalog roles, so there is no app-only equivalent.
 */
export async function getPurviewDataGovernanceTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'purviewDataGovernanceDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'purviewDataGovernance')
}

/**
 * Dataverse org token **on behalf of the signed-in user**.
 *
 * Dataverse applies the caller's own security roles, so this is strictly safer
 * than the app-only identity (which is usually a System Administrator).
 */
export async function getDataverseTokenForUser(instanceUrl: string): Promise<string> {
  // Token scope must use the root org URL (*.crm.dynamics.com), NOT the Web API
  // subdomain (*.api.crm.dynamics.com) — Dataverse rejects tokens with the wrong resource.
  const normalized = instanceUrl.replace(/\/+$/, '').replace(/\.api\.crm/i, '.crm')
  try {
    return await getDelegatedResourceToken([`${normalized}/.default`], 'dataverse')
  } catch (err) {
    // The generic helper keeps the raw Entra text server-side only; name the
    // missing permission so the browser can say what an administrator must grant.
    if (isDelegatedAuthRequiredError(err) && err.consentRequired && !err.clientDetail) {
      throw new DelegatedAuthRequiredError('consent_required', err.message, err.requiredScopes, dataverseConsentDetail())
    }
    throw err
  }
}

/**
 * Azure OpenAI / Cognitive Services data-plane token on behalf of the signed-in
 * user. Requires the caller to hold `Cognitive Services OpenAI User` (or
 * higher) on the target resource.
 */
export async function getCognitiveServicesTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'cognitiveServicesDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'cognitiveServices')
}

/**
 * Pick the right delegated audience for an Azure AI data-plane URL.
 *
 * A Foundry (AIServices) account serves two API families on the same host, and they
 * do **not** share an audience:
 *
 * | Route                                              | Audience                          |
 * | -------------------------------------------------- | --------------------------------- |
 * | `/openai/deployments/**`, `/openai/responses?api-version=…` | `cognitiveservices.azure.com` |
 * | `/openai/v1/**`, `/api/projects/**` (Foundry v1)    | `ai.azure.com`                    |
 *
 * Choosing on hostname alone sends classic Azure OpenAI calls to the Foundry
 * audience, which fails with AADSTS65001 unless the app registration has been
 * consented for `https://ai.azure.com` — a resource that is governed by Azure RBAC
 * rather than app-registration API permissions.
 *
 * The Foundry audience falls back to Cognitive Services when consent is missing, so
 * a tenant without `ai.azure.com` consent still gets a working inference call rather
 * than a hard failure.
 */
export async function getAzureAiToken(dataPlaneUrl: string): Promise<string> {
  let pathname = ''
  try {
    pathname = new URL(dataPlaneUrl).pathname
  } catch {
    /* unparseable URL — fall through to the Cognitive Services audience */
  }

  const needsFoundryAudience =
    pathname.startsWith('/openai/v1/') || pathname.startsWith('/api/projects/')

  if (!needsFoundryAudience) return getCognitiveServicesTokenForUser()

  try {
    return await getAIFoundryTokenForUser()
  } catch (err) {
    if (!isDelegatedAuthRequiredError(err)) throw err
    console.warn(
      '[getAzureAiToken] ai.azure.com token unavailable (%s) — retrying with the Cognitive Services audience',
      err.reason
    )
    return getCognitiveServicesTokenForUser()
  }
}

/** Log Analytics query API token on behalf of the signed-in user.
 *
 *  Also covers Application Insights: components are queried resource-centrically
 *  through Azure Monitor Logs (`api.loganalytics.azure.com`), which authenticates
 *  against this same resource. See src/lib/appInsightsQuery.ts.
 */
export async function getLogAnalyticsTokenForUser(
  scopes: DelegatedScopeKey | readonly string[] = 'logAnalyticsDefault'
): Promise<string> {
  return getDelegatedResourceToken(scopes, 'logAnalytics')
}

/**
 * ServiceNow access token **on behalf of the signed-in user**.
 *
 * The audience is the dedicated Entra app registration that represents the
 * ServiceNow instance (`SERVICENOW_ENTRA_APP_ID`), not Microsoft Graph and not
 * the portal's own app. ServiceNow validates the token through its OIDC
 * provider configuration and maps the `upn` claim to a `sys_user` record, so
 * ServiceNow enforces that person's roles and records them in its audit trail.
 * The portal app is pre-authorized for `user_impersonation` on that app, so no
 * `requiredResourceAccess` slot or consent grant is consumed.
 */
export async function getServiceNowTokenForUser(serviceNowAppId: string): Promise<string> {
  return getDelegatedResourceToken([`api://${serviceNowAppId}/user_impersonation`], 'serviceNow')
}

/** SharePoint tenant token on behalf of the signed-in user. */
export async function getSharePointTokenForUser(sharePointOrigin: string): Promise<string> {
  let origin: string
  try {
    origin = new URL(sharePointOrigin).origin
  } catch {
    throw new Error('Invalid SharePoint tenant URL')
  }
  return getDelegatedResourceToken([`${origin}/.default`], 'sharePoint')
}

// Re-export GraphClient type so other modules can use it
export type { GraphClient }

type GraphPageResponse<T> = { value?: T[]; '@odata.nextLink'?: string }

/**
 * Strip the Graph base + version segment off an `@odata.nextLink` so
 * `client.api()` (which re-prepends the base URL) does not produce
 * `/beta/beta/...` or `/v1.0/v1.0/...`.
 *
 * Exported because route handlers that page through the Graph SDK client with
 * their own `fetchPage` callback need it too. Prefer it over an ad-hoc
 * `.replace('https://graph.microsoft.com/v1.0', '')`, which leaves a
 * beta-prefixed link unstripped and produces a `/beta/beta/...` 404.
 */
export function nextLinkToClientPath(nextLink: string): string {
  try {
    const parsed = new URL(nextLink)
    return (parsed.pathname + parsed.search).replace(/^\/(?:beta|v1\.0)(?=\/|$)/, '')
  } catch {
    return nextLink // already relative
  }
}

/**
 * Fetches pages of a Graph collection through the Graph client, reporting
 * whether the collection was retrieved in full.
 *
 * Prefer this over {@link getAllPages} in route handlers: it returns
 * `complete: false` when the page cap is hit, so the route can tell the UI the
 * list is partial instead of silently presenting a truncated list as the whole
 * tenant. See `graphPagination.ts` for why the walk is bounded.
 *
 * Throttling/retry is handled inside the client's own fetch layer.
 *
 * @param endpoint - Initial Graph API path (e.g. `/users`)
 * @param client   - Authenticated Graph client
 * @param options  - Optional `select`, `pageSize` (first request only), `maxPages`, `label`,
 *                   `laterPageFailure` (`'throw'` rethrows a later-page failure instead of returning a partial result)
 */
export async function getAllPagesWithCompleteness<T>(
  endpoint: string,
  client: Awaited<ReturnType<typeof getGraphClient>>,
  options?: {
    select?: string
    pageSize?: number
    maxPages?: number
    label?: string
    laterPageFailure?: 'incomplete' | 'throw'
  }
): Promise<PagedCollection<T>> {
  return collectGraphPages<T>(
    async (nextLink) => {
      if (nextLink) {
        return (await client.api(nextLinkToClientPath(nextLink)).get()) as GraphPageResponse<T>
      }
      let apiCall = client.api(endpoint)
      if (options?.select) apiCall = apiCall.select(options.select)
      if (options?.pageSize) apiCall = apiCall.top(options.pageSize)
      return (await apiCall.get()) as GraphPageResponse<T>
    },
    {
      maxPages: options?.maxPages,
      label: options?.label ?? `graph ${endpoint}`,
      laterPageFailure: options?.laterPageFailure,
    }
  )
}

/**
 * Fetches all pages of a paginated Graph API collection.
 *
 * @deprecated for new route handlers — this drops the completeness signal, so a
 * caller cannot tell a whole collection apart from one cut off at the page cap.
 * Use {@link getAllPagesWithCompleteness} and surface `complete` to the UI.
 *
 * @param endpoint - Initial Graph API path (e.g. `/users`)
 * @param client   - Authenticated Graph client from `getGraphClient()`
 * @param options  - Optional `select`, `pageSize` (applied to first request), and `maxPages` (default 50)
 */
export async function getAllPages<T>(
  endpoint: string,
  client: Awaited<ReturnType<typeof getGraphClient>>,
  options?: { select?: string; pageSize?: number; maxPages?: number }
): Promise<T[]> {
  const { items } = await getAllPagesWithCompleteness<T>(endpoint, client, {
    ...options,
    maxPages: options?.maxPages ?? 50,
  })
  return items
}

/**
 * @deprecated App-only (client-credentials). Use {@link getPowerPlatformTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getPowerPlatformToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID
  const clientId = process.env.AZURE_CLIENT_ID
  const clientSecret = process.env.AZURE_CLIENT_SECRET

  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials: AZURE_TENANT_ID, AZURE_CLIENT_ID, or AZURE_CLIENT_SECRET')
  }

  try {
    return await (async () => {
      const tokenRes = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          scope: 'https://api.powerplatform.com/.default',
          grant_type: 'client_credentials',
        }),
      })

      if (!tokenRes.ok) {
        const errorText = await tokenRes.text()
        throw new Error(`Failed to get Power Platform token: ${errorText}`)
      }

      const { access_token } = await tokenRes.json() as TokenResponse
      return access_token
    })()
  } catch (error) {
    console.error('Error getting Power Platform token:', error)
    throw error
  }
}

// ---------------------------------------------------------------------------
// Generic helper — all named token functions below delegate to this.
// Tokens are not stored in the response cache: access tokens are bearer
// credentials and must not be written to the shared (Redis) store. `cacheKey`
// is retained so existing call sites stay unchanged.
// ---------------------------------------------------------------------------
async function fetchCachedClientCredentialsToken(
  scope: string,
  _cacheKey: string,
  clientId: string,
  clientSecret: string,
  tenantId: string,
  label: string
): Promise<string> {
  const tokenRes = await fetch(
    `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        scope,
        grant_type: 'client_credentials',
      }),
    }
  )
  if (!tokenRes.ok) {
    const text = await tokenRes.text()
    throw new Error(`Failed to get ${label} token: ${text}`)
  }
  const { access_token } = await tokenRes.json() as TokenResponse
  return access_token
}

/** Cached token for `https://api.bap.microsoft.com` (Power Platform BAP API, DLP policies, environments). */
/**
 * @deprecated App-only (client-credentials). Use {@link getBapTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getBapToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials: AZURE_TENANT_ID, AZURE_CLIENT_ID, or AZURE_CLIENT_SECRET')
  }
  return fetchCachedClientCredentialsToken(
    'https://api.bap.microsoft.com/.default',
    `bap-token:${tenantId}:${clientId}`,
    clientId, clientSecret, tenantId, 'BAP'
  )
}

/** Cached token for a Dataverse org (`${instanceUrl}/.default`). Uses DATAVERSE_* creds when present. */
/**
 * @deprecated App-only (client-credentials). Use {@link getDataverseTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getDataverseToken(instanceUrl: string): Promise<string> {
  const tenantId = process.env.DATAVERSE_TENANT_ID || process.env.AZURE_TENANT_ID
  const clientId = process.env.DATAVERSE_CLIENT_ID || process.env.AZURE_CLIENT_ID
  const clientSecret = process.env.DATAVERSE_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Dataverse/Azure credentials for Dataverse token')
  }
  // Token scope must use the root org URL (*.crm.dynamics.com), NOT the Web API
  // subdomain (*.api.crm.dynamics.com) — Dataverse rejects tokens with the wrong resource.
  const normalized = instanceUrl.replace(/\/+$/, '').replace(/\.api\.crm/i, '.crm')
  return fetchCachedClientCredentialsToken(
    `${normalized}/.default`,
    `dataverse-token:${tenantId}:${clientId}:${normalized}`,
    clientId, clientSecret, tenantId, 'Dataverse'
  )
}

/** Cached token for a SharePoint tenant root (`https://tenant.sharepoint.com/.default`). */
/**
 * @deprecated App-only (client-credentials). Use {@link getSharePointTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getSharePointToken(sharePointOrigin: string): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials for SharePoint token')
  }

  let origin: string
  try {
    origin = new URL(sharePointOrigin).origin
  } catch {
    throw new Error('Invalid SharePoint tenant URL')
  }

  return fetchCachedClientCredentialsToken(
    `${origin}/.default`,
    `sharepoint-token:${tenantId}:${clientId}:${origin}`,
    clientId, clientSecret, tenantId, 'SharePoint'
  )
}

/** Cached token for `https://api.applicationinsights.io` (App Insights REST API). */
/**
 * @deprecated App-only (client-credentials). Use {@link getAppInsightsTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getAppInsightsToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials for App Insights token')
  }
  return fetchCachedClientCredentialsToken(
    'https://api.applicationinsights.io/.default',
    `appinsights-token:${tenantId}:${clientId}`,
    clientId, clientSecret, tenantId, 'Application Insights'
  )
}

/**
 * Fetch a fresh (non-cached) App Insights token directly from Entra ID.
 * Call this after detecting a TokenExpired 403 from the App Insights API to
 * recover without waiting for the next cache revalidation cycle.
 */
/**
 * @deprecated App-only (client-credentials). Use {@link getAppInsightsTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getFreshAppInsightsToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials for App Insights token')
  }
  const tokenRes = await fetch(
    `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        scope: 'https://api.applicationinsights.io/.default',
        grant_type: 'client_credentials',
      }),
    }
  )
  if (!tokenRes.ok) {
    const text = await tokenRes.text()
    throw new Error(`Failed to get fresh Application Insights token: ${text}`)
  }
  const { access_token } = await tokenRes.json() as TokenResponse
  return access_token
}

/** Cached token for `https://cognitiveservices.azure.com` (Azure OpenAI / Cognitive Services). */
/**
 * @deprecated App-only (client-credentials). Use {@link getCognitiveServicesTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getCognitiveServicesToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials for Cognitive Services token')
  }
  return fetchCachedClientCredentialsToken(
    'https://cognitiveservices.azure.com/.default',
    `cognitive-services-token:${tenantId}:${clientId}`,
    clientId, clientSecret, tenantId, 'Cognitive Services'
  )
}

/** Cached token for `https://api.loganalytics.io` (Log Analytics REST API). */
/**
 * @deprecated App-only (client-credentials). Use {@link getLogAnalyticsTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getLogAnalyticsToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials for Log Analytics token')
  }
  return fetchCachedClientCredentialsToken(
    'https://api.loganalytics.io/.default',
    `loganalytics-token:${tenantId}:${clientId}`,
    clientId, clientSecret, tenantId, 'Log Analytics'
  )
}

/** Cached token for `https://outlook.office365.com` (Exchange / OWA REST API). */
/**
 * @deprecated App-only (client-credentials). Use {@link getExchangeOwaTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getExchangeOwaToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials for Exchange OWA token')
  }
  return fetchCachedClientCredentialsToken(
    'https://outlook.office365.com/.default',
    `exchange-owa-token:${tenantId}:${clientId}`,
    clientId, clientSecret, tenantId, 'Exchange OWA'
  )
}

/** Cached token for `https://ai.azure.com` (Azure AI Foundry). */
/**
 * @deprecated App-only (client-credentials). Use {@link getAIFoundryTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getAIFoundryToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials for AI Foundry token')
  }
  return fetchCachedClientCredentialsToken(
    'https://ai.azure.com/.default',
    `ai-foundry-token:${tenantId}:${clientId}`,
    clientId, clientSecret, tenantId, 'AI Foundry'
  )
}

/**
 * @deprecated App-only (client-credentials). Use {@link getPowerAppsTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getPowerAppsToken(): Promise<string> {
  const tenantId = process.env.AZURE_TENANT_ID!
  const clientId = process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.AZURE_CLIENT_SECRET!
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Azure credentials for Power Apps token')
  }
  return fetchCachedClientCredentialsToken(
    'https://service.powerapps.com/.default',
    `powerapps-token:${tenantId}:${clientId}`,
    clientId, clientSecret, tenantId, 'Power Apps'
  )
}

/** Cached token for Microsoft Defender for Endpoint (`https://api.security.microsoft.com`).
 *  Uses DEFENDER_ATP_* credentials when present, falls back to AZURE_* creds. */
/**
 * @deprecated App-only (client-credentials). Use {@link getDefenderTokenForUser} instead —
 * delegated calls are attributable to the signed-in user and honor their RBAC.
 * Retained only so scripts/audit-auth-mode.mjs can keep policing reintroduction.
 */
export async function getDefenderToken(): Promise<string> {
  const tenantId = process.env.DEFENDER_ATP_TENANT_ID ?? process.env.DEFENDER_ATP_TEANT_ID /* legacy typo */ ?? process.env.AZURE_TENANT_ID!
  const clientId = process.env.DEFENDER_ATP_CLIENT_ID ?? process.env.AZURE_CLIENT_ID!
  const clientSecret = process.env.DEFENDER_ATP_CLIENT_SECRET ?? process.env.AZURE_CLIENT_SECRET!
  const scope = process.env.DEFENDER_ATP_SCOPE ?? 'https://api.security.microsoft.com/.default'
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Missing Defender ATP credentials: set DEFENDER_ATP_CLIENT_ID/SECRET/TENANT_ID or AZURE_CLIENT_ID/SECRET/TENANT_ID')
  }
  return fetchCachedClientCredentialsToken(
    scope,
    `defender-atp-token:${tenantId}:${clientId}`,
    clientId, clientSecret, tenantId, 'Defender ATP'
  )
}
