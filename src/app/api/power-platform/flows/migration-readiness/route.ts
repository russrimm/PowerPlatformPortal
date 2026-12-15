// GET /api/power-platform/flows/migration-readiness
//
// Read-only preflight for moving cloud flows from one environment to another
// through the supported chain (make solution-aware, export, import). It reads
// flow inventory, connection references, and the target's data policies and
// reports, per flow, what would block the move and what a person would still
// have to do. It never creates, migrates, exports, or imports anything.
//
// Query:
//   sourceEnvironmentId  (required) environment to read flows from
//   targetEnvironmentId  (required) environment the flows would move to; must differ
//   tenant               (optional) registered tenant GUID
//   refresh              (optional) "true" to bypass the caller-scoped cache
//
// Upstream calls are all GET. The Flow admin API and Dataverse reads use the
// signed-in user's delegated tokens. There is no app-only fallback.

import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { cache2min, isRefreshRequest, keyForRefresh, scopeCacheKey } from '@/lib/cache'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import {
  composeReadinessResponse,
  isDefaultEnvironmentId,
  type FlowMigrationReadinessResponse,
  type ReadinessEnvironmentInfo,
} from '@/lib/power-platform/flow-migration-readiness'
import {
  collectSourceFlows,
  collectTargetDlp,
  FlowReadError,
  type ReadinessEnvironment,
} from '@/lib/power-platform/flow-migration-readiness.server'
import { ReadinessEnvironmentIdSchema, ReadinessGuidSchema } from '@/lib/power-platform/readiness/contracts'
import { authorizeReadinessTenant, listReadinessEnvironments } from '@/lib/power-platform/readiness/scope.server'
import { ReadinessProviderError } from '@/lib/power-platform/readiness/transport.server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }
const DEFAULT_RETRY_AFTER_SECONDS = 30
const MAX_RETRY_AFTER_SECONDS = 300

const QuerySchema = z
  .object({
    sourceEnvironmentId: ReadinessEnvironmentIdSchema,
    targetEnvironmentId: ReadinessEnvironmentIdSchema,
    tenant: ReadinessGuidSchema.optional(),
    refresh: z.enum(['true', 'false']).optional(),
  })
  .strict()
  .refine((value) => value.sourceEnvironmentId.toLowerCase() !== value.targetEnvironmentId.toLowerCase(), {
    message: 'Source and target environments must differ',
  })

const FAILURE_COPY = {
  denied:
    'Power Automate denied access to the flows in the source environment. This page needs the Power Platform Administrator or Environment Admin role.',
  throttled: 'Power Automate is throttling requests. Wait a moment, then try again.',
  unavailable: 'Power Automate could not return flow data. Try again later.',
  notFound: 'The selected environment is not available in this tenant.',
  generic: 'Failed to analyze flow migration readiness',
} as const

function failure(status: number, error: string, code: string, headers?: Record<string, string>) {
  return NextResponse.json({ error, code }, { status, headers: { ...NO_STORE, ...headers } })
}

/**
 * An upstream 401 is a provider denial, not an expired portal session. Returning
 * it as 401 would make the browser fetcher sign the user out, so it becomes 403.
 */
function mapFailure(error: unknown): NextResponse {
  if (error instanceof FlowReadError) {
    if (error.status === 401 || error.status === 403) return failure(403, FAILURE_COPY.denied, 'denied')
    if (error.status === 429) {
      const seconds = Math.min(error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS, MAX_RETRY_AFTER_SECONDS)
      return failure(429, FAILURE_COPY.throttled, 'throttled', { 'Retry-After': String(Math.max(1, seconds)) })
    }
    if (error.status === 404) return failure(404, FAILURE_COPY.notFound, 'not-found')
    return failure(502, FAILURE_COPY.unavailable, 'unavailable')
  }
  if (error instanceof ReadinessProviderError) {
    if (error.state === 'denied' || error.status === 401) return failure(403, FAILURE_COPY.denied, 'denied')
    if (error.status === 429) {
      return failure(429, FAILURE_COPY.throttled, 'throttled', { 'Retry-After': String(DEFAULT_RETRY_AFTER_SECONDS) })
    }
    return failure(502, FAILURE_COPY.unavailable, 'unavailable')
  }
  if (error instanceof TenantAccessError) {
    const status = [401, 403, 404].includes(error.status) ? error.status : 403
    return toClientError(error, { fallback: FAILURE_COPY.generic, status, logPrefix: 'flow-migration-readiness' })
  }
  return toClientError(error, { fallback: FAILURE_COPY.generic, logPrefix: 'flow-migration-readiness' })
}

function toInfo(environment: ReadinessEnvironment): ReadinessEnvironmentInfo {
  return {
    id: environment.id,
    displayName: environment.displayName,
    hasDataverse: environment.instanceUrl !== null,
    isDefault: isDefaultEnvironmentId(environment.id),
  }
}

async function buildReadiness(
  tenantId: string,
  source: ReadinessEnvironment,
  target: ReadinessEnvironment,
  signal: AbortSignal
): Promise<FlowMigrationReadinessResponse> {
  const [collected, dlp] = await Promise.all([
    collectSourceFlows(source, signal),
    collectTargetDlp(tenantId, target, signal),
  ])
  return composeReadinessResponse({
    tenantPrefix: tenantId,
    now: new Date(),
    source: toInfo(source),
    target: toInfo(target),
    flows: collected.flows,
    coverage: {
      list: collected.list,
      nonSolutionList: collected.nonSolutionList,
      detail: collected.detail,
      solutions: collected.solutions,
    },
    dlp,
  })
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const params = request.nextUrl.searchParams
  const parsed = QuerySchema.safeParse(Object.fromEntries(params))
  if (!parsed.success || [...params.keys()].some((key) => params.getAll(key).length !== 1)) {
    return failure(400, 'Invalid request. Choose a different source and target environment.', 'invalid-request')
  }
  const { sourceEnvironmentId, targetEnvironmentId, tenant } = parsed.data

  try {
    const context = await authorizeReadinessTenant(tenant)

    // Environment membership is rechecked on every request, including cache hits.
    const environments = await listReadinessEnvironments(context.tenantId, request.signal)
    const find = (id: string): ReadinessEnvironment | null => {
      const match = environments.environments.find((environment) => environment.id.toLowerCase() === id.toLowerCase())
      return match ? { id: match.id, displayName: match.displayName, instanceUrl: match.instanceUrl } : null
    }
    const source = find(sourceEnvironmentId)
    const target = find(targetEnvironmentId)
    if (!source || !target) {
      return environments.complete
        ? failure(404, FAILURE_COPY.notFound, 'not-found')
        : failure(502, FAILURE_COPY.unavailable, 'unavailable')
    }

    const key = await keyForRefresh(
      scopeCacheKey('pp:flow-migration-readiness', session, {
        tenant: context.tenantId.toLowerCase(),
        source: source.id.toLowerCase(),
        target: target.id.toLowerCase(),
      }),
      isRefreshRequest(request)
    )
    const result = await cache2min(key, () => buildReadiness(context.tenantId, source, target, request.signal))
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (error) {
    return mapFailure(error)
  }
}
