import type { NextRequest } from 'next/server'
import { reauthRequiredResponse, requireCsrf, requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { toClientError } from '@/lib/api-errors'
import { LONG_UPSTREAM_TIMEOUT_MS, fetchWithTimeout, isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import { dataverseHeaders } from '@/lib/power-platform/dataverseRead.server'
import { readDataverseWriteError } from '@/lib/power-platform/solutionWrite.server'
import { invalidateSolutionCaches } from '@/lib/power-platform/solutionCache.server'
import { DataverseCloneSolutionSchema } from '@/lib/schemas/dataverseSolutions'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/clone-solution
 *
 * Rolls an unmanaged solution and all of its patches into a new solution with the
 * `CloneAsSolution` action. The action requires the parent solution's unique name.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 * - parentSolutionUniqueName: string (required) — unique name of the solution being cloned
 * - displayName: string (required) — display name for the new solution
 * - versionNumber: string (required) — version for the new solution, higher than the parent's major.minor
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse
  const csrfResponse = requireCsrf(req)
  if (csrfResponse) return csrfResponse

  try {
    const parsed = DataverseCloneSolutionSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return Response.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
    }
    const { instanceUrl, displayName, parentSolutionUniqueName, versionNumber } = parsed.data

    const accessToken = await getUserDataverseToken(instanceUrl)

    const auditBase = {
      request: req,
      session,
      operation: 'dataverse.solution.clone',
      service: 'power-platform' as const,
      targetType: 'solution',
      targetId: parentSolutionUniqueName,
    }
    const auditDetails = {
      instanceHost: new URL(instanceUrl).hostname,
      parentSolutionUniqueName,
      versionNumber: String(versionNumber),
    }

    const cloneRes = await fetchWithTimeout(
      `${instanceUrl}/api/data/v9.2/CloneAsSolution`,
      {
        method: 'POST',
        headers: { ...dataverseHeaders(accessToken, { formattedValues: false }), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          DisplayName: displayName,
          ParentSolutionUniqueName: parentSolutionUniqueName,
          VersionNumber: versionNumber,
        }),
      },
      { timeoutMs: LONG_UPSTREAM_TIMEOUT_MS },
    )

    if (!cloneRes.ok) {
      const failure = await readDataverseWriteError(cloneRes)
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${cloneRes.status}`),
        details: { ...auditDetails, upstreamStatus: cloneRes.status },
      })
      return Response.json(
        { error: 'Failed to clone solution', errorKind: failure.kind, errorCode: failure.code },
        { status: cloneRes.status },
      )
    }

    const json = (await cloneRes.json().catch(() => ({}))) as { SolutionId?: string }
    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    const cacheFresh = await invalidateSolutionCaches(session, instanceUrl)

    return Response.json({
      solutionId: json.SolutionId,
      displayName,
      parentSolutionUniqueName,
      versionNumber,
      instanceUrl,
      message: 'Solution cloned successfully',
      cacheFresh,
    })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) {
      return reauthRequiredResponse(e.reason, e.requiredScopes)
    }
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'dataverse.solution.clone',
      service: 'power-platform',
      targetType: 'solution',
      error: e,
    })
    return toClientError(e, {
      fallback: 'Request failed',
      logPrefix: 'solution clone',
      extra: isUpstreamTimeoutError(e) ? { outcomeUnknown: true } : undefined,
    })
  }
}
