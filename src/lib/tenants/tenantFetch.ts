/**
 * Per-tenant Microsoft Graph fetch helpers.
 *
 * `tenantGraphFetch` calls a single tenant.
 * `fanOutGraphFetch` calls many tenants concurrently with bounded parallelism
 *   and returns a per-tenant result array — never throws on partial failures.
 */

import 'server-only'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { createLogger } from '@/lib/logger'
import { getTenantGraphToken } from '@/lib/tenants/tokens'
import type { FanOutResult, TenantFetchErrorCode } from '@/lib/tenants/types'
import { assertExternalUrl } from '@/lib/validators'

const log = createLogger('[tenantFetch]')

const DEFAULT_CONCURRENCY = 5
const DEFAULT_TIMEOUT_MS = 15_000
const GRAPH_ALLOWED_HOSTS = ['graph.microsoft.com']

function resolveGraphUrl(pathOrUrl: string): URL {
  const candidate = pathOrUrl.startsWith('http')
    ? pathOrUrl
    : `https://graph.microsoft.com${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`
  return assertExternalUrl(candidate, {
    allowedHostSuffixes: GRAPH_ALLOWED_HOSTS,
    allowedProtocols: ['https:'],
  })
}

export interface TenantGraphFetchOptions {
  method?: string
  body?: unknown
  /**
   * Extra request headers (record, `Headers`, or tuple array). A caller-supplied
   * `Authorization` header is always discarded; the helper owns the bearer token.
   */
  headers?: HeadersInit
  /** Override timeout for slow endpoints. */
  timeoutMs?: number
}

type FailureStage = 'input' | 'token' | 'request' | 'response'

/** Records where a request failed so fan-out can classify the error without wrapping it. */
const failureStages = new WeakMap<object, FailureStage>()

async function atStage<T>(stage: FailureStage, step: () => T | Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (err) {
    const tagged = err instanceof Error ? err : new Error(String(err))
    if (!failureStages.has(tagged)) failureStages.set(tagged, stage)
    throw tagged
  }
}

function buildRequestHeaders(
  token: string,
  callerHeaders: Headers,
  hasBody: boolean
): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (hasBody) headers['Content-Type'] = 'application/json'
  // Headers normalizes names to lower case, so any casing of Authorization is caught.
  for (const [name, value] of callerHeaders.entries()) {
    if (name === 'authorization') continue
    if (name === 'accept') headers.Accept = value
    else if (name === 'content-type') headers['Content-Type'] = value
    else headers[name] = value
  }
  headers.Authorization = `Bearer ${token}`
  return headers
}

async function doFetch(
  tenantId: string,
  pathOrUrl: string,
  options: TenantGraphFetchOptions
): Promise<{ status: number; data: unknown }> {
  const { url, callerHeaders } = await atStage('input', () => ({
    url: resolveGraphUrl(pathOrUrl),
    callerHeaders: new Headers(options.headers),
  }))
  const token = await atStage('token', () => getTenantGraphToken(tenantId))
  const headers = buildRequestHeaders(token, callerHeaders, options.body !== undefined)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  try {
    const { res, text } = await atStage('request', async () => {
      const response = await fetch(url.toString(), {
        method: options.method ?? 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
        redirect: 'error',
      })
      return { res: response, text: await response.text() }
    })

    let data: unknown = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = { raw: text }
      }
    }

    if (!res.ok) {
      const message =
        (data && typeof data === 'object' && 'error' in data
          ? // @ts-expect-error narrow
            data.error?.message || JSON.stringify(data.error)
          : null) || `HTTP ${res.status}`
      const failure = Object.assign(new Error(String(message)), { status: res.status })
      failureStages.set(failure, 'response')
      throw failure
    }

    return { status: res.status, data }
  } finally {
    clearTimeout(timeout)
  }
}

const FAILURE_MESSAGES: Record<TenantFetchErrorCode, string> = {
  invalid_request: 'The request could not be built.',
  reauth_required: 'Sign in again to query this tenant.',
  unsupported_tenant: 'This tenant does not support Microsoft Graph requests.',
  token_unavailable: 'Could not acquire a Microsoft Graph token for this tenant.',
  timeout: 'The tenant did not respond in time.',
  network_error: 'Could not reach Microsoft Graph.',
  unauthorized: 'Microsoft Graph denied the request.',
  not_found: 'The requested resource was not found.',
  throttled: 'Microsoft Graph is throttling requests.',
  upstream_unavailable: 'Microsoft Graph is temporarily unavailable.',
  upstream_error: 'Microsoft Graph rejected the request.',
}

function statusOf(err: Error): number | undefined {
  const status = (err as Error & { status?: unknown }).status
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

function classifyFailure(err: Error): { code: TenantFetchErrorCode; status?: number } {
  const status = statusOf(err)
  switch (failureStages.get(err)) {
    case 'input':
      return { code: 'invalid_request' }
    case 'token':
      if (isDelegatedAuthRequiredError(err)) return { code: 'reauth_required', status: 401 }
      if (status === 501) return { code: 'unsupported_tenant', status: 501 }
      return { code: 'token_unavailable' }
    case 'response':
      if (status === 401 || status === 403) return { code: 'unauthorized', status }
      if (status === 404) return { code: 'not_found', status }
      if (status === 429) return { code: 'throttled', status }
      if (status !== undefined && status >= 500) return { code: 'upstream_unavailable', status }
      return { code: 'upstream_error', status }
    default:
      return {
        code: err.name === 'AbortError' || err.name === 'TimeoutError' ? 'timeout' : 'network_error',
      }
  }
}

/** Call a Graph endpoint in a single tenant. Throws on failure. */
export async function tenantGraphFetch<T = unknown>(
  tenantId: string,
  path: string,
  options: TenantGraphFetchOptions = {}
): Promise<T> {
  const { data } = await doFetch(tenantId, path, options)
  return data as T
}

/**
 * Call a Graph endpoint across many tenants. Bounded concurrency, returns one
 * `FanOutResult` per tenant in the same order as the input array. Never throws
 * for individual tenant failures.
 */
export async function fanOutGraphFetch<T = unknown>(
  tenantIds: string[],
  path: string,
  options: TenantGraphFetchOptions & { concurrency?: number } = {}
): Promise<Array<FanOutResult<T>>> {
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY)
  const results: Array<FanOutResult<T>> = new Array(tenantIds.length)
  let cursor = 0

  async function worker() {
    while (true) {
      const index = cursor++
      if (index >= tenantIds.length) return
      const tenantId = tenantIds[index]
      const startedAt = Date.now()
      try {
        const { status, data } = await doFetch(tenantId, path, options)
        results[index] = {
          tenantId,
          ok: true,
          status,
          data: data as T,
          latencyMs: Date.now() - startedAt,
        }
      } catch (err) {
        const failure = err instanceof Error ? err : new Error(String(err))
        const { code, status } = classifyFailure(failure)
        // Raw upstream, Key Vault, and token-endpoint text stays in server logs only.
        log.warn('Tenant Graph request failed', {
          tenantId,
          code,
          status,
          stage: failureStages.get(failure),
          reason: failure.message,
        })
        results[index] = {
          tenantId,
          ok: false,
          error: FAILURE_MESSAGES[code],
          errorCode: code,
          status,
          latencyMs: Date.now() - startedAt,
        }
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, tenantIds.length) }, () => worker())
  await Promise.all(workers)
  return results
}
