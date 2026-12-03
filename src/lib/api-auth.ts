/**
 * API Route Authentication Utilities
 * 
 * This module provides authentication helpers for API routes to enforce
 * the BFF (Backend-for-Frontend) security architecture.
 * 
 * SECURITY REQUIREMENTS:
 * - ALL API routes MUST verify user authentication
 * - API routes are public HTTP endpoints and need explicit auth checks
 * - Never expose tokens or sensitive session data to clients
 * - User-triggered routes SHOULD use delegated (OBO) tokens, not app-only.
 *   See `docs/DELEGATED-AUTH-MIGRATION.md` and `withDelegatedAuth` below.
 * 
 * @see docs/copilot-instructions.md - BFF Security Architecture
 */

import { auth } from '@/lib/auth'
import { unstable_rethrow } from 'next/navigation'
import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import { getRoleFromSession, hasPermission, type Permission } from '@/lib/rbac'
import { validateCsrf } from '@/lib/csrf'
import { isDelegatedAuthRequiredError, type DelegatedAuthReason } from '@/lib/auth/errors'
import { getGraphClientForUser } from '@/lib/graphClient'
import { getRequestedTenantId } from '@/lib/dal/tenant-context'

/**
 * Authentication error response.
 *
 * MUST be called (not returned bare) so each request gets a fresh Response.
 * Sharing a single Response across requests consumes its body stream after the
 * first send, leaving subsequent 401s with an empty body and breaking clients
 * that do `res.json()`.
 */
export const UNAUTHORIZED_RESPONSE = () => NextResponse.json(
  {
    error: 'Unauthorized',
    message: 'Authentication required. Please sign in.'
  },
  { status: 401 }
)

/**
 * Verify that the current request has a valid authenticated session.
 * 
 * @returns Session object if authenticated, null otherwise
 * 
 * @example
 * ```typescript
 * export async function GET(request: NextRequest) {
 *   const session = await verifyAuth()
 *   if (!session) return UNAUTHORIZED_RESPONSE()
 *   
 *   // Your protected API logic here
 * }
 * ```
 */
export async function verifyAuth(): Promise<Session | null> {
  try {
    const session = await auth()
    
    // Verify session exists and has user
    if (!session?.user || session.error) {
      return null
    }
    session.user.resourceTenantId = await getRequestedTenantId() ?? undefined
    
    return session
  } catch (error) {
    // Next signals "this page is dynamic" (and redirects) with errors. Swallowing one
    // is what logged DYNAMIC_SERVER_USAGE at build time; everything else fails closed.
    unstable_rethrow(error)
    console.error('[API Auth] Error verifying session:', error)
    return null
  }
}

/**
 * Higher-order function to wrap API route handlers with authentication.
 * 
 * This provides a clean, declarative way to protect API routes without
 * repeating auth checks in every handler.
 * 
 * @param handler - The API route handler function
 * @returns Wrapped handler with authentication check
 * 
 * @example
 * ```typescript
 * export const GET = withAuth(async (request: NextRequest, session: Session) => {
 *   // session is guaranteed to be authenticated here
 *   return NextResponse.json({ user: session.user })
 * })
 * ```
 */
export function withAuth<T extends any[]>(
  handler: (request: NextRequest, session: Session, ...args: T) => Promise<NextResponse>
) {
  return async (request: NextRequest, ...args: T): Promise<NextResponse> => {
    const session = await verifyAuth()
    
    if (!session) {
      return UNAUTHORIZED_RESPONSE()
    }
    
    return handler(request, session, ...args)
  }
}

/**
 * Verify same-origin CSRF protection for mutating API routes.
 */
export function requireCsrf(request: NextRequest): NextResponse | null {
  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json(
      { error: 'CSRF validation failed', reason: csrf.reason },
      { status: 403 }
    )
  }

  return null
}

/**
 * Type guard to check if user has admin role
 */
export function isAdmin(session: Session): boolean {
  return getRoleFromSession(session) === 'admin'
}

/**
 * Check if the session role has a specific permission.
 */
export function hasPermissionForSession(session: Session, permission: Permission): boolean {
  const role = getRoleFromSession(session)
  return hasPermission(role, permission)
}

/**
 * Verify permission and return forbidden response if missing.
 *
 * The 403 body names the permission that was missing. That is a static name
 * from the role table, never a user, tenant or resource, so the UI can say
 * exactly what is needed without guessing from the status code.
 */
export function requirePermission(session: Session, permission: Permission): NextResponse | null {
  if (!hasPermissionForSession(session, permission)) {
    return FORBIDDEN_RESPONSE(permission)
  }
  return null
}

/**
 * Verify admin role and return unauthorized response if not admin
 * 
 * @example
 * ```typescript
 * export async function DELETE(request: NextRequest) {
 *   const session = await verifyAuth()
 *   if (!session) return UNAUTHORIZED_RESPONSE()
 *   if (!isAdmin(session)) return FORBIDDEN_RESPONSE()
 *   
 *   // Admin-only logic here
 * }
 * ```
 */
export const FORBIDDEN_RESPONSE = (requiredPermission?: Permission) => NextResponse.json(
  {
    error: 'Forbidden',
    message: 'Insufficient permissions. Admin access required.',
    ...(requiredPermission ? { code: 'portal_permission_required', requiredPermission } : {}),
  },
  { status: 403 }
)

/**
 * Extract and validate user email from session
 * 
 * @param session - Authenticated session
 * @returns User email or null if not available
 */
export function getUserEmail(session: Session): string | null {
  return session.user?.email || null
}

/**
 * Create a standardized error response for API routes
 * 
 * @param message - User-friendly error message
 * @param status - HTTP status code (default: 500)
 * @param details - Optional additional details for development
 * @returns NextResponse with error JSON
 */
export function createErrorResponse(
  message: string,
  status: number = 500,
  details?: unknown
): NextResponse {
  const response: Record<string, unknown> = {
    error: true,
    message,
  }
  
  // Only include details in development
  if (details && process.env.NODE_ENV !== 'production') {
    response.details = details
  }
  
  return NextResponse.json(response, { status })
}

/**
 * Standard 401 response for delegated-auth failures (`DelegatedAuthRequiredError`).
 *
 * Clients should listen for `error: 'reauth_required'` and trigger sign-in
 * (or `signIn('azure-ad', { scope })` for incremental consent when
 * `requiredScopes` is present).
 */
export function reauthRequiredResponse(
  reason: DelegatedAuthReason | string,
  requiredScopes?: string[]
): NextResponse {
  return NextResponse.json(
    {
      error: 'reauth_required',
      reason,
      ...(requiredScopes && requiredScopes.length > 0 ? { requiredScopes } : {}),
    },
    { status: 401 }
  )
}

/**
 * Wrap an API route handler with authentication **and** a pre-built
 * delegated Graph client. The handler is invoked only after the OBO
 * token has been acquired; if acquisition fails the wrapper returns
 * `401 reauth_required` with the failure reason.
 *
 * This is the migration target for routes that today call
 * `verifyAuth()` followed by `getGraphClient()` (app-only). Switching to
 * `withDelegatedAuth` is a one-line edit per route.
 *
 * @example
 * ```ts
 * export const GET = withDelegatedAuth(async (request, session, { graph }) => {
 *   const me = await graph.api('/me').get()
 *   return NextResponse.json(me)
 * })
 * ```
 */
export function withDelegatedAuth<T extends any[]>(
  handler: (
    request: NextRequest,
    session: Session,
    deps: { graph: Awaited<ReturnType<typeof getGraphClientForUser>> },
    ...args: T
  ) => Promise<NextResponse>,
  options: { useBeta?: boolean } = {}
) {
  return async (request: NextRequest, ...args: T): Promise<NextResponse> => {
    const session = await verifyAuth()
    if (!session) return UNAUTHORIZED_RESPONSE()

    let graph: Awaited<ReturnType<typeof getGraphClientForUser>>
    try {
      graph = await getGraphClientForUser({ useBeta: options.useBeta })
    } catch (err) {
      if (isDelegatedAuthRequiredError(err)) {
        return reauthRequiredResponse(err.reason, err.requiredScopes)
      }
      throw err
    }

    return handler(request, session, { graph }, ...args)
  }
}
