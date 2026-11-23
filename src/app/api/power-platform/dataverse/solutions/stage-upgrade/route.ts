import type { NextRequest } from 'next/server'
import { reauthRequiredResponse, requireCsrf, requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { toClientError } from '@/lib/api-errors'
import { LONG_UPSTREAM_TIMEOUT_MS, fetchWithTimeout, isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import { dataverseHeaders } from '@/lib/power-platform/dataverseRead.server'
import { readDataverseWriteError } from '@/lib/power-platform/solutionWrite.server'
import { invalidateSolutionCaches } from '@/lib/power-platform/solutionCache.server'
import { DataverseStageUpgradeSchema } from '@/lib/schemas/dataverseSolutions'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/stage-upgrade
 *
 * Imports a managed solution file, stages it as a holding solution and applies the
 * upgrade in one step with the `StageAndUpgrade` action. The action is synchronous,
 * so a large solution can take minutes; to watch progress, import the file as a
 * holding solution with `/import` and apply it later with `/delete-promote`.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 * - customizationFile: string (required) — base64-encoded solution zip
 * - importJobId: string (required) — GUID the caller generates for the import job
 * - overwriteUnmanagedCustomizations: boolean (default false)
 * - publishWorkflows: boolean (default true)
 * - skipProductUpdateDependencies: boolean (default false)
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse
  const csrfResponse = requireCsrf(req)
  if (csrfResponse) return csrfResponse

  try {
    const parsed = DataverseStageUpgradeSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return Response.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
    }
    const {
      instanceUrl,
      customizationFile,
      importJobId,
      overwriteUnmanagedCustomizations,
      publishWorkflows,
      skipProductUpdateDependencies,
    } = parsed.data

    const accessToken = await getUserDataverseToken(instanceUrl)

    const auditBase = {
      request: req,
      session,
      operation: 'dataverse.solution.stage_and_upgrade',
      service: 'power-platform' as const,
      targetType: 'dataverse-environment',
      targetId: new URL(instanceUrl).hostname,
    }
    const auditDetails = { resourceId: importJobId, action: 'StageAndUpgrade' }

    const upgradeRes = await fetchWithTimeout(
      `${instanceUrl}/api/data/v9.2/StageAndUpgrade`,
      {
        method: 'POST',
        headers: { ...dataverseHeaders(accessToken, { formattedValues: false }), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          CustomizationFile: customizationFile,
          ImportJobId: importJobId,
          OverwriteUnmanagedCustomizations: overwriteUnmanagedCustomizations,
          PublishWorkflows: publishWorkflows,
          SkipProductUpdateDependencies: skipProductUpdateDependencies,
        }),
      },
      { timeoutMs: LONG_UPSTREAM_TIMEOUT_MS },
    )

    if (!upgradeRes.ok) {
      const failure = await readDataverseWriteError(upgradeRes)
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${upgradeRes.status}`),
        details: { ...auditDetails, upstreamStatus: upgradeRes.status },
      })
      return Response.json(
        {
          error: 'Failed to stage and upgrade solution',
          errorKind: failure.kind,
          errorCode: failure.code,
          connectionReferences: failure.connectionReferences,
          importJobId,
        },
        { status: upgradeRes.status },
      )
    }

    const json = (await upgradeRes.json().catch(() => ({}))) as { SolutionId?: string }
    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    const cacheFresh = await invalidateSolutionCaches(session, instanceUrl)

    return Response.json({
      solutionId: json.SolutionId,
      importJobId,
      instanceUrl,
      message: 'Solution imported and upgraded successfully',
      cacheFresh,
    })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) {
      return reauthRequiredResponse(e.reason, e.requiredScopes)
    }
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'dataverse.solution.stage_and_upgrade',
      service: 'power-platform',
      targetType: 'dataverse-environment',
      error: e,
    })
    return toClientError(e, {
      fallback: 'Request failed',
      logPrefix: 'solution stage-and-upgrade',
      extra: isUpstreamTimeoutError(e) ? { outcomeUnknown: true } : undefined,
    })
  }
}
