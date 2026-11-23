import type { NextRequest } from 'next/server'
import { reauthRequiredResponse, requireCsrf, requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { toClientError } from '@/lib/api-errors'
import { LONG_UPSTREAM_TIMEOUT_MS, fetchWithTimeout, isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import { parseJsonBody } from '@/lib/parseBody'
import { dataverseHeaders } from '@/lib/power-platform/dataverseRead.server'
import { readDataverseWriteError } from '@/lib/power-platform/solutionWrite.server'
import { invalidateSolutionCaches } from '@/lib/power-platform/solutionCache.server'
import { DataverseDeletePromoteSchema } from '@/lib/schemas/dataverseSolutions'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/delete-promote
 *
 * Applies a staged solution upgrade with the `DeleteAndPromote` action: the managed
 * solution named by `UniqueName`, and all of its patches, are replaced by the holding
 * solution that a staged import created. The action completes synchronously and
 * returns the promoted solution's ID; there is no async operation to poll.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 * - solutionName: string (required) — unique name of the solution being replaced
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse
  const csrfResponse = requireCsrf(req)
  if (csrfResponse) return csrfResponse

  try {
    const { value: body, error: bodyError } = await parseJsonBody(req, DataverseDeletePromoteSchema)
    if (bodyError) return bodyError
    const { instanceUrl, solutionName } = body

    const accessToken = await getUserDataverseToken(instanceUrl)

    const auditBase = {
      request: req,
      session,
      operation: 'dataverse.solution.delete_and_promote',
      service: 'power-platform' as const,
      targetType: 'solution',
      targetId: solutionName,
    }
    const auditDetails = { instanceHost: new URL(instanceUrl).hostname, solutionName }

    const promoteRes = await fetchWithTimeout(
      `${instanceUrl}/api/data/v9.2/DeleteAndPromote`,
      {
        method: 'POST',
        headers: { ...dataverseHeaders(accessToken, { formattedValues: false }), 'Content-Type': 'application/json' },
        body: JSON.stringify({ UniqueName: solutionName }),
      },
      { timeoutMs: LONG_UPSTREAM_TIMEOUT_MS },
    )

    if (!promoteRes.ok) {
      const failure = await readDataverseWriteError(promoteRes)
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${promoteRes.status}`),
        details: { ...auditDetails, upstreamStatus: promoteRes.status },
      })
      return Response.json(
        { error: 'Failed to apply the staged upgrade', errorKind: failure.kind, errorCode: failure.code },
        { status: promoteRes.status },
      )
    }

    const json = (await promoteRes.json().catch(() => ({}))) as { SolutionId?: string }
    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    const cacheFresh = await invalidateSolutionCaches(session, instanceUrl)

    return Response.json({
      solutionId: json.SolutionId,
      solutionName,
      instanceUrl,
      message: 'Staged upgrade applied: the holding solution replaced the original solution',
      cacheFresh,
    })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) {
      return reauthRequiredResponse(e.reason, e.requiredScopes)
    }
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'dataverse.solution.delete_and_promote',
      service: 'power-platform',
      targetType: 'solution',
      error: e,
    })
    return toClientError(e, {
      fallback: 'Request failed',
      logPrefix: 'solution delete-and-promote',
      extra: isUpstreamTimeoutError(e) ? { outcomeUnknown: true } : undefined,
    })
  }
}
