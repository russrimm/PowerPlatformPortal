import 'server-only'
import { NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'
import { tenantAccessErrorBody } from '@/lib/accessErrors'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import { isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import { LiveReadError } from './live-metadata.server'

/**
 * Shared helpers for the solution analysis routes: safe error bodies that the
 * shared access-state mapper understands, and one in-flight analysis per user
 * and tenant.
 */

export const NO_STORE = { 'Cache-Control': 'private, no-store' } as const

export interface RouteFailure {
  status: number
  body: Record<string, unknown>
}

const SOLUTION_UNAVAILABLE = 'The solution is not available to your account in this environment.'

/**
 * Maps any failure to a status and a client-safe body. Raw upstream text never
 * leaves the server. A solution the caller cannot read and a solution that does
 * not exist produce the same response, so the route is not an existence oracle.
 */
export async function describeFailure(error: unknown, fallback: string, logPrefix: string): Promise<RouteFailure> {
  if (error instanceof TenantAccessError) {
    const body = tenantAccessErrorBody(error, 'You do not have access to this tenant or environment.')
    // Static, safe messages for unsupported scopes (for example a secondary tenant without a Dataverse organization).
    if (error.status === 409 || error.status === 400) body.error = error.message
    return { status: error.status, body }
  }
  if (error instanceof LiveReadError) {
    if (error.status === 401) {
      const response = toClientError(new DelegatedAuthRequiredError('token_expired'), { fallback, logPrefix })
      return { status: response.status, body: (await response.json()) as Record<string, unknown> }
    }
    if (error.status === 403 || error.status === 404) {
      return { status: 403, body: { error: SOLUTION_UNAVAILABLE, code: 'dataverse_role_required' } }
    }
    if (error.status === 400) return { status: 400, body: { error: 'Invalid solution analysis request.' } }
    return { status: 502, body: { error: 'Dataverse could not be read right now. Try again in a few minutes.', code: 'dataverse_unavailable' } }
  }
  if (isUpstreamTimeoutError(error)) {
    return { status: 504, body: { error: 'Dataverse did not answer in time. Try again in a few minutes.', code: 'dataverse_unavailable' } }
  }
  const response = toClientError(error, { fallback, logPrefix })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

export async function failureResponse(error: unknown, fallback: string, logPrefix: string): Promise<NextResponse> {
  const failure = await describeFailure(error, fallback, logPrefix)
  return NextResponse.json(failure.body, { status: failure.status, headers: NO_STORE })
}

const REGISTRY_KEY = '__solutionAnalysisInflight'

function registry(): Map<string, number> {
  const holder = globalThis as unknown as Record<string, Map<string, number> | undefined>
  holder[REGISTRY_KEY] ??= new Map<string, number>()
  return holder[REGISTRY_KEY]
}

/** A run that dies without releasing cannot block the user for longer than this. */
export const INFLIGHT_TTL_MS = 11 * 60_000

/**
 * Claims the single analysis slot for a user and tenant. Returns a release
 * function, or `null` when a run is already in progress. In-memory and per
 * instance, like the rate limiter fallback; documented as best effort.
 */
export function acquireInflight(key: string, ttlMs = INFLIGHT_TTL_MS): (() => void) | null {
  const map = registry()
  const now = Date.now()
  const existing = map.get(key)
  if (existing !== undefined && existing > now) return null
  const expires = now + ttlMs
  map.set(key, expires)
  let released = false
  return () => {
    if (released) return
    released = true
    if (map.get(key) === expires) map.delete(key)
  }
}

export function resetInflightForTests(): void {
  registry().clear()
}
