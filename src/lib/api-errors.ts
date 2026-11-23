/**
 * API Error Response Helpers
 *
 * Converts server-side errors into client-safe JSON responses.
 *
 * SECURITY (OWASP A05 — Security Misconfiguration):
 * - The full error (message, code, details, stack) is ALWAYS logged
 *   server-side for debugging.
 * - In production, ONLY a generic fallback message is returned to the
 *   client. Never `error.message`, `error.details`, or `error.stack`.
 * - In development, the raw fields are echoed to aid local debugging.
 *
 * Preserves an upstream HTTP status when the error carries `.status` or
 * `.statusCode` (Azure SDK / Graph SDK / node-fetch convention). Any status
 * outside the 4xx/5xx range is clamped to 500.
 *
 * @see docs/copilot-instructions.md — "Never expose internal errors"
 */

import { NextResponse } from 'next/server'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'

export interface ToClientErrorOptions {
  /**
   * Human-readable fallback message shown to the client. MUST NOT contain
   * anything that reveals internal state (tenant IDs, URLs, stack frames).
   * Defaults to a bland "Request failed".
   */
  fallback?: string
  /**
   * Override the HTTP status. When omitted, derived from `err.status` or
   * `err.statusCode` (Azure/Graph SDK convention); falls back to 500.
   */
  status?: number
  /**
   * Extra safe fields to merge into the response body. Use for booleans /
   * flags that the client depends on (e.g. `success: false`, `requiresAuth`,
   * `notConfigured`). MUST NOT contain sensitive data.
   */
  extra?: Record<string, unknown>
  /**
   * Optional prefix for the server-side log line (e.g. the route name).
   */
  logPrefix?: string
}

interface ErrorLike {
  message?: unknown
  code?: unknown
  details?: unknown
  stack?: unknown
  status?: unknown
  statusCode?: unknown
  consentRequired?: unknown
  clientDetail?: unknown
}

function asErrorLike(err: unknown): ErrorLike | null {
  if (err === null || err === undefined) return null
  if (typeof err !== 'object' && typeof err !== 'function') return null
  return err as ErrorLike
}

/**
 * Recognize a delegated-auth failure and build the 401 body the UI expects.
 *
 * Two producers feed this:
 *  - `DelegatedAuthRequiredError` (the canonical typed error), and
 *  - plain errors tagged `consentRequired = true` by the token helpers in
 *    `src/lib/ppToken.ts`.
 *
 * Both must land on the same shape, otherwise an AADSTS65001 configuration gap
 * surfaces as an opaque 500 and the client shows a generic failure instead of
 * an actionable "admin consent required" state.
 *
 * Returns `null` when the error is not a delegated-auth failure.
 */
function buildDelegatedAuthBody(err: unknown): Record<string, unknown> | null {
  const typed = isDelegatedAuthRequiredError(err) ? err : null
  const errLike = asErrorLike(err)
  const taggedConsent = errLike?.consentRequired === true

  if (!typed && !taggedConsent) return null

  const reason = typed?.reason ?? 'consent_required'
  const body: Record<string, unknown> = {
    error: 'reauth_required',
    reason,
  }

  const requiredScopes = typed?.requiredScopes
  if (requiredScopes) body.requiredScopes = requiredScopes

  if (reason === 'consent_required') {
    body.consentRequired = true
  }

  // `clientDetail` is vetted as safe to render; `message` is not (it can carry
  // raw AADSTS trace/correlation IDs), so it is only echoed outside production.
  const detail =
    typeof typed?.clientDetail === 'string' && typed.clientDetail
      ? typed.clientDetail
      : typeof errLike?.clientDetail === 'string' && errLike.clientDetail
        ? errLike.clientDetail
        : process.env.NODE_ENV !== 'production' && typeof errLike?.message === 'string'
          ? errLike.message
          : undefined
  if (detail) body.details = detail

  return body
}

function deriveStatus(err: ErrorLike | null, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override)) return override
  const raw =
    typeof err?.status === 'number' ? err.status
    : typeof err?.statusCode === 'number' ? err.statusCode
    : undefined
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 400 && raw < 600) {
    return raw
  }
  return 500
}

/**
 * Build a client-safe JSON response body. Kept separate so callers using
 * `Response` (Web) or `new NextResponse(...)` can consume the object.
 */
export function buildClientErrorBody(
  err: unknown,
  opts: ToClientErrorOptions = {},
): Record<string, unknown> {
  const fallback = opts.fallback ?? 'Request failed'
  const errLike = asErrorLike(err)

  const body: Record<string, unknown> = { error: fallback }
  if (opts.extra) Object.assign(body, opts.extra)

  if (process.env.NODE_ENV !== 'production' && errLike) {
    if (typeof errLike.message === 'string' && errLike.message) {
      body.message = errLike.message
    }
    if (typeof errLike.code === 'string' && errLike.code) {
      body.code = errLike.code
    }
    if (errLike.details !== undefined && errLike.details !== null) {
      body.details = errLike.details
    }
    if (typeof errLike.stack === 'string' && errLike.stack) {
      body.stack = errLike.stack
    }
  }

  return body
}

/**
 * Convert a server-side error to a client-safe JSON `NextResponse`.
 *
 * @example
 *   try {
 *     ...
 *   } catch (err) {
 *     return toClientError(err, { fallback: 'Failed to fetch users' })
 *   }
 */
export function toClientError(
  err: unknown,
  opts: ToClientErrorOptions = {},
): NextResponse {
  const authBody = buildDelegatedAuthBody(err)
  if (authBody) {
    console.error(`[${opts.logPrefix ?? 'API'}] Delegated auth required (${authBody.reason}):`, err)
    return NextResponse.json(authBody, { status: 401 })
  }

  const errLike = asErrorLike(err)
  const status = deriveStatus(errLike, opts.status)

  // Always log the full error server-side for operators.
  console.error(`[${opts.logPrefix ?? 'API'}] Error (status=${status}):`, err)

  return NextResponse.json(buildClientErrorBody(err, opts), { status })
}

/**
 * Variant that returns a plain `Response` (for routes that use `new Response`
 * rather than `NextResponse.json`, e.g. streaming or raw JSON handlers).
 */
export function toClientErrorResponse(
  err: unknown,
  opts: ToClientErrorOptions = {},
): Response {
  const authBody = buildDelegatedAuthBody(err)
  if (authBody) {
    console.error(`[${opts.logPrefix ?? 'API'}] Delegated auth required (${authBody.reason}):`, err)
    return new Response(
      JSON.stringify(authBody),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const errLike = asErrorLike(err)
  const status = deriveStatus(errLike, opts.status)

  console.error(`[${opts.logPrefix ?? 'API'}] Error (status=${status}):`, err)

  return new Response(JSON.stringify(buildClientErrorBody(err, opts)), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
