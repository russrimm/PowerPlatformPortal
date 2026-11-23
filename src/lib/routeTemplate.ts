import type { Session } from 'next-auth'

import {
  createErrorResponse,
  FORBIDDEN_RESPONSE,
  hasPermissionForSession,
  reauthRequiredResponse,
  requireCsrf as requireCsrfProtection,
  UNAUTHORIZED_RESPONSE,
  verifyAuth,
} from '@/lib/api-auth'
import type { Permission } from '@/lib/rbac'
import { getGraphClientForUser } from '@/lib/graphClient'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'

/** Lazily-built helpers injected into the handler context. */
type RouteHelpers = {
  /**
   * On-demand delegated Graph client. Calling this triggers OBO token
   * acquisition; if it fails, the wrapper translates the
   * `DelegatedAuthRequiredError` into a 401 `reauth_required` response.
   * Use only when you actually need to call Graph.
   */
  getGraph: (opts?: { useBeta?: boolean }) => ReturnType<typeof getGraphClientForUser>
}

type RouteContext<TParams> = {
  request: Request
  session: Session
  params: TParams
} & RouteHelpers

type RouteOptions = {
  requireCsrf?: boolean
  permission?: Permission
  errorMessage?: string
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function getDefaultParams<TParams>(): TParams {
  return {} as TParams
}

export function withRouteTemplate<TParams = unknown>(
  handler: (ctx: RouteContext<TParams>) => Promise<Response>,
  options: RouteOptions = {}
) {
  const {
    requireCsrf,
    permission,
    errorMessage = 'Internal server error',
  } = options

  return async (request: Request, routeContext?: { params?: TParams }): Promise<Response> => {
    try {
      const session = await verifyAuth()
      if (!session) return UNAUTHORIZED_RESPONSE()

      const isMutation = MUTATING_METHODS.has(request.method.toUpperCase())
      const effectiveRequireCsrf = requireCsrf ?? isMutation
      const effectivePermission = permission ?? (isMutation ? 'portal.write' : 'portal.read')

      if (effectiveRequireCsrf) {
        const csrfResponse = requireCsrfProtection(request as any)
        if (csrfResponse) return csrfResponse
      }

      if (!hasPermissionForSession(session, effectivePermission)) {
        return FORBIDDEN_RESPONSE()
      }

      const helpers: RouteHelpers = {
        getGraph: (opts) => getGraphClientForUser(opts ?? {}),
      }

      return await handler({
        request,
        session,
        params: routeContext?.params ?? getDefaultParams<TParams>(),
        ...helpers,
      })
    } catch (error) {
      if (isDelegatedAuthRequiredError(error)) {
        return reauthRequiredResponse(error.reason, error.requiredScopes)
      }
      console.error('[RouteTemplate] Unhandled route error:', error)
      return createErrorResponse(errorMessage, 500)
    }
  }
}
