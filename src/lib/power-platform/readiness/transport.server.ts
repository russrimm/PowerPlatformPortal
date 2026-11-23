import 'server-only'

import { z } from 'zod'
import { fetchWithRetry } from '@/lib/graphFetch'
import { toClientError } from '@/lib/api-errors'
import type { Evidence, EvidenceState } from './contracts'

export class ReadinessProviderError extends Error {
  constructor(readonly state: Exclude<EvidenceState, 'complete' | 'partial'>, readonly status = 502) {
    super('Readiness provider evidence is unavailable.')
    this.name = 'ReadinessProviderError'
  }
}

export function readinessSignal(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(60_000)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

function continuation(initial: URL, value: string): URL {
  let candidate: URL
  try {
    candidate = new URL(value)
  } catch {
    throw new ReadinessProviderError('unavailable')
  }
  if (
    candidate.protocol !== 'https:' || candidate.origin !== initial.origin ||
    candidate.pathname !== initial.pathname || candidate.username || candidate.password ||
    candidate.hash || value.length > 16_384
  ) throw new ReadinessProviderError('unavailable')
  // An opaque cursor may change; the resource, filter and field projection may not.
  for (const [key, expected] of initial.searchParams) {
    if (key !== '$skip' && key !== '$skiptoken' && candidate.searchParams.get(key) !== expected) {
      throw new ReadinessProviderError('unavailable')
    }
  }
  for (const key of candidate.searchParams.keys()) {
    if (
      candidate.searchParams.getAll(key).length !== 1 ||
      (!initial.searchParams.has(key) && key !== '$skip' && key !== '$skiptoken')
    ) throw new ReadinessProviderError('unavailable')
  }
  return candidate
}

export async function readReadinessCollection<T>(
  initialUrl: URL,
  schema: z.ZodType<T>,
  authorizeAndGetToken: () => Promise<string>,
  signal: AbortSignal,
  limits: { maxRows?: number; maxPages?: number; nextLinkKey?: '@odata.nextLink' | '@odata.nextlink' } = {},
): Promise<Evidence<T>> {
  const { maxRows = 1_000, maxPages = 8, nextLinkKey = '@odata.nextLink' } = limits
  const envelopeSchema = z.object({
    value: z.array(z.unknown()),
    '@odata.nextLink': z.string().min(1).nullable().optional(),
    '@odata.nextlink': z.string().min(1).nullable().optional(),
  })
  const items: T[] = []
  const seen = new Set<string>()
  let url = initialUrl
  for (let page = 0; page < maxPages; page += 1) {
    signal.throwIfAborted()
    if (seen.has(url.href)) return { items, state: 'partial' }
    seen.add(url.href)
    const token = await authorizeAndGetToken()
    signal.throwIfAborted()
    let response: Response
    try {
      response = await fetchWithRetry(url.href, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
          Prefer: 'odata.maxpagesize=250',
        },
      }, {
        maxAttempts: 2, timeoutMs: 15_000, maxDelayMs: 2_000,
        maxResponseBytes: 2 * 1024 * 1024, label: 'readiness',
      })
    } catch {
      signal.throwIfAborted()
      throw new ReadinessProviderError('unavailable')
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new ReadinessProviderError(
        response.status === 403 ? 'denied'
          : response.status === 404 || response.status === 405 || response.status === 501 ? 'unsupported'
            : 'unavailable',
        response.status,
      )
    }
    let json: unknown
    try {
      json = await response.json()
    } catch {
      throw new ReadinessProviderError('unavailable')
    }
    const envelope = envelopeSchema.safeParse(json)
    if (!envelope.success) throw new ReadinessProviderError('unavailable')
    const alternateKey = nextLinkKey === '@odata.nextLink' ? '@odata.nextlink' : '@odata.nextLink'
    if (envelope.data[alternateKey]) throw new ReadinessProviderError('unavailable')
    for (const row of envelope.data.value) {
      const parsed = schema.safeParse(row)
      if (!parsed.success) throw new ReadinessProviderError('unavailable')
      if (items.length === maxRows) return { items, state: 'partial' }
      items.push(parsed.data)
    }
    const next = envelope.data[nextLinkKey]
    if (!next) return { items, state: 'complete' }
    url = continuation(initialUrl, next)
    if (items.length === maxRows) return { items, state: 'partial' }
  }
  return { items, state: 'partial' }
}

export async function captureReadinessEvidence<T>(
  read: () => Promise<Evidence<T>>,
): Promise<Evidence<T>> {
  try {
    return await read()
  } catch (error) {
    // Auth, scope and cancellation failures terminate the request. Only bounded
    // provider failures become missing evidence; consent error identity survives.
    if (!(error instanceof ReadinessProviderError) || error.status === 401) throw error
    toClientError(error, { fallback: 'Readiness evidence unavailable', logPrefix: 'readiness-evidence' })
    return { state: error.state, items: [] }
  }
}

export async function readinessErrorResponse(error: unknown): Promise<Response> {
  const response = toClientError(error, {
    fallback: 'Unable to load readiness evidence', logPrefix: 'power-platform-readiness',
  })
  const body: unknown = await response.json()
  const safe = z.object({
    error: z.string(),
    reason: z.string().optional(),
    consentRequired: z.boolean().optional(),
    requiredScopes: z.array(z.string()).optional(),
  }).parse(body)
  // The general helper includes diagnostics outside production. This workspace
  // never returns upstream bodies, flow definitions, or token error diagnostics.
  return Response.json(safe, { status: response.status, headers: { 'Cache-Control': 'no-store' } })
}
