import 'server-only'

import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getAzureTokenForUser, getPurviewDataGovernanceTokenForUser } from '@/lib/graphClient'

import { extractErrorCode, type UpstreamFailure } from './failure'
import { isAllowedPurviewHost } from './validation'

/**
 * Network edge of the Purview feature. Every call carries the signed-in user's
 * delegated token; there is no app-only fallback. Only the status code and a
 * short error code are logged, never a token, URL query, or response body.
 */

export const REQUEST_TIMEOUT_MS = 25_000
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

// Client-safe text; keep under 300 characters or the browser drops it.
export const PURVIEW_CONSENT_DETAIL =
  'Microsoft Purview consent is missing. An administrator must grant this app the delegated permission on the ' +
  'Azure Purview API (https://purview.azure.net). See docs/power-platform-api-permissions.md.'

export const ARM_CONSENT_DETAIL =
  'Azure Resource Manager consent is missing. An administrator must grant this app the Azure Service Management ' +
  'delegated permission user_impersonation. See docs/power-platform-api-permissions.md.'

async function withConsentDetail<T>(detail: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (isDelegatedAuthRequiredError(error) && error.consentRequired && !error.clientDetail) {
      throw new DelegatedAuthRequiredError('consent_required', error.message, error.requiredScopes, detail)
    }
    throw error
  }
}

export function acquirePurviewToken(): Promise<string> {
  return withConsentDetail(PURVIEW_CONSENT_DETAIL, () => getPurviewDataGovernanceTokenForUser())
}

export function acquireArmToken(): Promise<string> {
  return withConsentDetail(ARM_CONSENT_DETAIL, () => getAzureTokenForUser())
}

export type UpstreamResult<T> = { ok: true; status: number; data: T } | ({ ok: false } & UpstreamFailure)

export interface UpstreamRequest {
  /** Short stable name used in logs, for example `datamap:search`. */
  label: string
  method?: 'GET' | 'POST'
  /** JSON-serializable body for the documented read-only POST queries. */
  body?: unknown
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (!text) return { ok: true, value: null }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

function networkFailure(error: unknown, label: string): UpstreamFailure {
  const name = error instanceof Error ? error.name : ''
  const cause = error instanceof Error ? (error as { cause?: { code?: unknown } }).cause : undefined
  const code = typeof cause?.code === 'string' ? cause.code : null
  if (name === 'AbortError' || name === 'TimeoutError') {
    console.warn(`[purview:${label}] request timed out`)
    return { kind: 'timeout', httpStatus: null, errorCode: null }
  }
  if (code === 'ENOTFOUND') {
    console.warn(`[purview:${label}] host not found`)
    return { kind: 'dns', httpStatus: null, errorCode: null }
  }
  console.warn(`[purview:${label}] request failed (${code ?? (name || 'error')})`)
  return { kind: 'network', httpStatus: null, errorCode: null }
}

/**
 * One Purview data-plane call. `path` is built by this code (never taken from
 * the browser or from an upstream `nextLink`) and `host` must pass the
 * allowlist, so the bearer token can only go to a Purview endpoint.
 */
export async function purviewRequest<T = unknown>(
  token: string,
  host: string,
  path: string,
  request: UpstreamRequest,
): Promise<UpstreamResult<T>> {
  if (!isAllowedPurviewHost(host) || !path.startsWith('/') || path.startsWith('//')) {
    throw new Error('Refusing a request outside the Purview endpoints')
  }
  const method = request.method ?? 'GET'
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (method === 'POST') headers['Content-Type'] = 'application/json'

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(`https://${host}${path}`, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(request.body ?? {}) : undefined,
      redirect: 'manual',
      cache: 'no-store',
      signal: controller.signal,
    })

    if (response.status >= 300 && response.status < 400) {
      console.warn(`[purview:${request.label}] unexpected redirect (HTTP ${response.status})`)
      return { ok: false, kind: 'redirect', httpStatus: response.status, errorCode: null }
    }
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > MAX_RESPONSE_BYTES) {
      return { ok: false, kind: 'too_large', httpStatus: response.status, errorCode: null }
    }
    const text = await response.text()
    if (text.length > MAX_RESPONSE_BYTES) {
      return { ok: false, kind: 'too_large', httpStatus: response.status, errorCode: null }
    }
    const parsed = parseJson(text)

    if (!response.ok) {
      const errorCode = parsed.ok ? extractErrorCode(parsed.value) : null
      console.warn(`[purview:${request.label}] HTTP ${response.status}${errorCode ? ` code=${errorCode}` : ''}`)
      return { ok: false, kind: 'http', httpStatus: response.status, errorCode }
    }
    if (!parsed.ok) {
      console.warn(`[purview:${request.label}] HTTP ${response.status} with an unreadable body`)
      return { ok: false, kind: 'bad_body', httpStatus: response.status, errorCode: null }
    }
    return { ok: true, status: response.status, data: parsed.value as T }
  } catch (error) {
    return { ok: false, ...networkFailure(error, request.label) }
  } finally {
    clearTimeout(timer)
  }
}
