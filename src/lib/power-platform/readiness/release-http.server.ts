import 'server-only'

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'
import { fetchWithRetry } from '@/lib/graphFetch'
import { readBoundedJson } from '@/lib/http/boundedJson'
import { isSameCollectionUrl } from '@/lib/validators'

export const RELEASE_RESPONSE_BYTES = 2 * 1024 * 1024

export class ReleaseEvidenceError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export function releaseSignal(signal?: AbortSignal): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])])
}

export async function readReleaseJson(url: string, token: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetchWithRetry(url, {
    method: 'GET',
    cache: 'no-store',
    redirect: 'error',
    signal,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Prefer: 'odata.maxpagesize=100',
    },
  }, {
    maxAttempts: 2, timeoutMs: 15_000, maxDelayMs: 5_000,
    maxResponseBytes: RELEASE_RESPONSE_BYTES, label: 'Readiness release evidence',
  })
  if (!response.ok) {
    throw new ReleaseEvidenceError(response.status, 'The evidence provider did not return a successful response.')
  }
  return readBoundedJson(response, RELEASE_RESPONSE_BYTES, {
    createError: () => new ReleaseEvidenceError(502, 'The evidence provider returned an invalid or oversized response.'),
  })
}

export function parseReleaseResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ReleaseEvidenceError(502, 'The evidence provider returned an unexpected response.')
  return parsed.data
}

export const releasePageSchema = z.object({
  value: z.array(z.unknown()).max(10_000),
  '@odata.nextLink': z.string().max(16_384).nullish(),
  nextLink: z.string().max(16_384).nullish(),
})

export function releasePageIsPartial(
  page: z.infer<typeof releasePageSchema>,
  collectionUrl: string,
): boolean {
  for (const cursor of [page['@odata.nextLink'], page.nextLink]) {
    if (!cursor) continue
    let valid = isSameCollectionUrl(collectionUrl, cursor)
    if (valid) {
      const url = new URL(cursor)
      valid = !url.username && !url.password && !url.hash
    }
    if (!valid) throw new ReleaseEvidenceError(502, 'The evidence provider returned an invalid continuation.')
  }
  // One bounded page only. Never forward credentials to an upstream cursor.
  return page.value.length > 100 || !!page['@odata.nextLink'] || !!page.nextLink
}

export async function releaseErrorResponse(error: unknown, fallback: string): Promise<NextResponse> {
  const safe = toClientError(error, { fallback, logPrefix: 'Readiness evidence' })
  const body: unknown = await safe.json()
  const auth = z.object({
    error: z.literal('reauth_required'),
    reason: z.enum(['no_session', 'no_user_token', 'token_expired', 'consent_required', 'invalid_grant', 'obo_failed']),
    consentRequired: z.boolean().optional(),
    requiredScopes: z.array(z.string().max(512)).max(50).optional(),
  }).safeParse(body)
  // The shared error helper includes diagnostics in development; this surface
  // never returns exception messages, provider bodies, or stacks.
  return NextResponse.json(auth.success ? auth.data : {
    error: fallback,
    status: safe.status === 403 ? 'denied' : safe.status === 404 || safe.status === 409 ? 'unsupported' : 'unavailable',
  }, { status: safe.status, headers: { 'Cache-Control': 'no-store' } })
}
