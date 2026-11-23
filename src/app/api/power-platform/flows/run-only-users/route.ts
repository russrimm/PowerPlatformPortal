import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import { getServerTokens } from '@/lib/getServerToken'
import { fetchWithRetry } from '@/lib/graphFetch'
import { collectGraphPages } from '@/lib/graphPagination'
import { getGraphClientForUser } from '@/lib/graphClient'
import { getPowerAutomateDelegatedToken } from '@/lib/ppToken'
import { flowPrincipalDisplayName } from '@/lib/power-platform/flowPrincipalDisplayName'
import { GuidSchema } from '@/lib/schemas/primitives'
import {
  FlowDirectoryNamesSchema,
  FlowRunOnlyUsersPageSchema,
  FlowRunOnlyUsersQuerySchema,
  type FlowRunOnlyUsersResponse,
} from '@/lib/schemas/flow-run-only-users'

async function resolveDisplayNames(value: FlowRunOnlyUsersResponse['value']) {
  const ids = new Set<string>()
  for (const permission of value) {
    const principal = permission.properties.principal
    if (flowPrincipalDisplayName(principal)) continue
    const parsedId = GuidSchema.safeParse(principal.id)
    if (parsedId.success) ids.add(parsedId.data.toLowerCase())
  }
  if (ids.size === 0) return value

  // The sharing list is already capped at getByIds' documented 1,000-ID limit.
  const graph = await getGraphClientForUser()
  const response = await graph.api('/directoryObjects/getByIds')
    .timeout(15_000).retryBudget(5000)
    .post<unknown>({ ids: [...ids], types: ['user', 'group'] })
  const parsed = FlowDirectoryNamesSchema.safeParse(response)
  if (!parsed.success) {
    throw Object.assign(new Error('Invalid directory display name response.'), { status: 502 })
  }
  const names = new Map<string, string | null>()
  for (const principal of parsed.data.value) {
    const id = principal.id.toLowerCase()
    if (!ids.has(id) || names.has(id)) {
      throw Object.assign(new Error('Unexpected directory display name response.'), { status: 502 })
    }
    names.set(id, flowPrincipalDisplayName(principal))
  }
  return value.map(permission => {
    const principal = permission.properties.principal
    if (flowPrincipalDisplayName(principal)) return permission
    return {
      ...permission,
      properties: {
        ...permission.properties,
        principal: { ...principal, displayName: names.get(principal.id.toLowerCase()) ?? null },
      },
    }
  })
}

/**
 * Read-only sharing metadata, separate from the workflow definition.
 * https://learn.microsoft.com/connectors/flowmanagement/#list-flow-run-only-users
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const params = new URL(request.url).searchParams
    const parsed = FlowRunOnlyUsersQuerySchema.safeParse({
      environmentId: params.get('environmentId'),
      flowId: params.get('flowId'),
    })
    if (!parsed.success) {
      return Response.json({ error: 'Valid environmentId and flowId are required.' }, { status: 400 })
    }

    const tenant = await authorizeTenant('portal.read')
    // ppToken uses this configured authority, not the active-tenant selector.
    if (tenant.tenantId.toLowerCase() !== session.user?.tenantId?.toLowerCase()) {
      throw new TenantAccessError('Run-only user metadata is unavailable for the selected tenant.', 403)
    }

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken && !idToken && !refreshToken) {
      throw new DelegatedAuthRequiredError('no_user_token')
    }
    const token = await getPowerAutomateDelegatedToken({
      userAccessToken: accessToken, userIdToken: idToken, refreshToken,
    })
    const { environmentId, flowId } = parsed.data
    const initial = new URL(
      `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${encodeURIComponent(environmentId)}/flows/${encodeURIComponent(flowId)}/users?api-version=2016-11-01`,
    )
    const visited = new Set<string>()
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)])

    const fetchPage = async (nextLink?: string) => {
      const next = nextLink ? new URL(nextLink, initial) : initial
      if (next.origin !== initial.origin || next.pathname !== initial.pathname ||
          next.username || next.password || next.hash || visited.has(next.href)) {
        throw Object.assign(new Error('Invalid run-only user continuation.'), { status: 502 })
      }
      visited.add(next.href)
      const response = await fetchWithRetry(next.href, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        cache: 'no-store',
        redirect: 'error',
        signal,
      }, {
        maxAttempts: 2, timeoutMs: 15_000, maxResponseBytes: 1_048_576,
        label: 'flow-run-only-users',
      })
      if (!response.ok) {
        throw Object.assign(new Error('Power Automate could not return run-only user metadata.'), {
          status: response.status,
        })
      }
      const body: unknown = await response.json()
      const result = FlowRunOnlyUsersPageSchema.safeParse(body)
      if (!result.success) {
        throw Object.assign(new Error('Invalid run-only user metadata response.'), { status: 502 })
      }
      return {
        value: result.data.value,
        '@odata.nextLink': result.data.nextLink || result.data['@odata.nextLink'] || undefined,
      }
    }

    // The collector retains partial data on later failures. Sharing reads must
    // preserve denials and malformed responses through the safe error boundary.
    let pageFailure: { error: unknown } | undefined
    const result = await collectGraphPages(async nextLink => {
      try {
        return await fetchPage(nextLink)
      } catch (error) {
        pageFailure = { error }
        throw error
      }
    }, { maxPages: 10, maxItems: 1000, label: 'flow-run-only-users' })
    if (pageFailure) throw pageFailure.error

    return Response.json({
      value: await resolveDisplayNames(result.items.slice(0, 1000)),
      complete: result.complete && result.items.length <= 1000,
    } satisfies FlowRunOnlyUsersResponse, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Unable to load run-only users. Open the flow in Power Automate to review its sharing.',
      logPrefix: 'Flow run-only users',
    })
  }
}
