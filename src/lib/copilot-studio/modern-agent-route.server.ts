import 'server-only'

import { NextResponse, type NextRequest } from 'next/server'
import type { Session } from 'next-auth'
import { requireCsrf, requirePermission, reauthRequiredResponse, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { requireAccountTenantId } from '@/lib/accountTenant'
import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { checkRateLimit } from '@/lib/rateLimiter'
import { logger } from '@/lib/logger'
import { DataverseError } from './modern-agent-dataverse.server'
import { MODERN_AGENT_MESSAGES, type ModernAgentFailureCode } from './modern-agent-create-contracts'

/** Shared guards and safe error mapping for the three modern-agent routes. */

export const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } as const
const MAX_BODY_BYTES = 64 * 1024

export function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...PRIVATE_HEADERS, ...headers } })
}

/** A failure the person can act on. The text comes from a fixed table and never echoes upstream content. */
export function failure(code: ModernAgentFailureCode, status: number, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return json({ error: MODERN_AGENT_MESSAGES[code], code, ...extra }, status, headers)
}

export interface ModernAgentAuth {
  session: Session
  tenantId: string
  userId: string
}

/**
 * Authentication, portal write permission, CSRF, a per-person rate limit, and
 * the authorized tenant, in that order and all before any body is read or any
 * upstream call is made. Creating an agent is a write, so reading its status
 * needs the same permission as starting it.
 */
export async function authorizeModernAgentRequest(request: NextRequest, route: string): Promise<{ ok: true; auth: ModernAgentAuth } | { ok: false; response: NextResponse }> {
  const session = await verifyAuth()
  if (!session) return { ok: false, response: UNAUTHORIZED_RESPONSE() }
  const denied = requirePermission(session, 'portal.write')
  if (denied) return { ok: false, response: denied }
  const csrf = requireCsrf(request)
  if (csrf) return { ok: false, response: csrf }
  try {
    const context = await authorizeTenant('portal.write')
    // Delegated Dataverse tokens are issued for the signed-in tenant. A selected secondary tenant must fail, never fall back.
    const configured = await requireAccountTenantId()
    if (configured.toLowerCase() !== context.tenantId.toLowerCase()) {
      return { ok: false, response: failure('secondary_tenant', 409) }
    }
    const limit = await checkRateLimit({
      user: `${context.tenantId}:${context.userId}`, ip: 'modern-agent', route, bucket: 'write', authenticated: true,
    })
    if (!limit.allowed) return { ok: false, response: failure('rate_limited', 429, {}, { 'Retry-After': String(limit.retryAfterSeconds) }) }
    return { ok: true, auth: { session, tenantId: context.tenantId, userId: context.userId } }
  } catch (error) {
    return { ok: false, response: authorizationFailure(error) }
  }
}

function authorizationFailure(error: unknown) {
  if (error instanceof TenantAccessError) {
    if (error.status === 401) return UNAUTHORIZED_RESPONSE()
    return json({
      error: 'You do not have access to this tenant.',
      ...(error.requiredPermission ? { code: 'portal_permission_required', requiredPermission: error.requiredPermission } : {}),
    }, error.status === 409 ? 409 : 403)
  }
  return toClientError(error, { fallback: 'Unable to verify access to this tenant.', logPrefix: 'Modern agent' })
}

/** Reads a bounded JSON body. Returns undefined for anything that is not valid JSON within the limit. */
export async function readBoundedJson(request: NextRequest): Promise<unknown> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return undefined
  try {
    const text = await request.text()
    if (text.length > MAX_BODY_BYTES) return undefined
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * Maps any failure to a fixed, plain-language response. `writeStarted` marks a
 * request that may have reached the import, whose outcome is then unknown
 * rather than failed.
 */
export function modernAgentFailure(error: unknown, options: { writeStarted?: boolean; extra?: Record<string, unknown> } = {}): NextResponse {
  const extra = options.extra ?? {}
  if (isDelegatedAuthRequiredError(error)) {
    return toClientError(error, { fallback: MODERN_AGENT_MESSAGES.failed, logPrefix: 'Modern agent' })
  }
  if (error instanceof DataverseError) {
    logger.warn('Modern agent Dataverse request failed', { kind: error.kind, status: error.status })
    if (error.kind === 'unauthorized') return reauthRequiredResponse('invalid_grant')
    if (error.kind === 'forbidden') return failure('dataverse_role_required', 403, extra)
    if (error.kind === 'throttled') {
      return failure('throttled', 429, extra, { 'Retry-After': String(error.retryAfterSeconds ?? 30) })
    }
    if (options.writeStarted && (error.outcomeUnknown || error.kind === 'timeout' || error.kind === 'unavailable' || error.kind === 'redirect')) {
      return failure('import_unconfirmed', 502, { ...extra, creationUnconfirmed: true })
    }
    if (error.kind === 'not_found') return failure('not_found', 404, extra)
    if (error.kind === 'rejected') return failure(options.writeStarted ? 'import_rejected' : 'invalid_request', 422, extra)
    return failure(error.kind === 'timeout' ? 'timeout' : 'unavailable', error.kind === 'timeout' ? 504 : 502, extra)
  }
  logger.error('Modern agent request failed')
  return failure('failed', 500, extra)
}
