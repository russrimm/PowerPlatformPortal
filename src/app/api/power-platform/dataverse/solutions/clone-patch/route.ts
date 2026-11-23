import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseClonePatchSchema } from '@/lib/schemas/dataverseSolutions'
import { invalidateSolutionCaches } from '@/lib/power-platform/solutionCache.server'
import { logSensitiveAction } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/clone-patch
 *
 * Creates a patch solution from a parent solution via CloneAsPatch.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 * - displayName: string (required) — friendly name for the new patch
 * - parentSolutionUniqueName: string (required) — unique name of the parent solution
 * - versionNumber: string (required) — version for the patch e.g. "1.0.0.1"
 */
export const POST = withRouteTemplate(async ({ request, session }) => {
  try {
    const parsed = DataverseClonePatchSchema.safeParse(await request.json())
    if (!parsed.success) {
      return Response.json({ error: 'Invalid clone patch request', issues: parsed.error.issues }, { status: 400 })
    }

    const { instanceUrl, displayName, parentSolutionUniqueName, versionNumber } = parsed.data
    const accessToken = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')

    const cloneRes = await fetch(`${base}/api/data/v9.2/CloneAsPatch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify({
        DisplayName: displayName,
        ParentSolutionUniqueName: parentSolutionUniqueName,
        VersionNumber: versionNumber,
      }),
    })

    if (!cloneRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.solution.clone-patch',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'solution',
        targetId: parentSolutionUniqueName,
        details: { action: 'CloneAsPatch', upstreamStatus: cloneRes.status },
      })
      return Response.json({ error: 'Failed to clone solution as patch' }, { status: cloneRes.status })
    }

    const json = await cloneRes.json().catch(() => ({})) as { SolutionId?: string }
    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.solution.clone-patch',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'solution',
      targetId: parentSolutionUniqueName,
      details: { action: 'CloneAsPatch', upstreamStatus: cloneRes.status },
    })
    const cacheFresh = await invalidateSolutionCaches(session, instanceUrl)
    return Response.json({
      solutionId: json.SolutionId,
      displayName,
      parentSolutionUniqueName,
      versionNumber,
      instanceUrl,
      message: 'Solution cloned as patch successfully',
      cacheFresh,
    })
  } catch (error) {
    console.error(
      '[Clone Patch] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    throw error
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to clone solution as patch',
})
