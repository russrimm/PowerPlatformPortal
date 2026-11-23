import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseRemoveComponentSchema } from '@/lib/schemas/dataverseSolutions'
import { invalidateSolutionCaches } from '@/lib/power-platform/solutionCache.server'
import { logSensitiveAction } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/remove-component
 *
 * Removes a component from a solution via RemoveSolutionComponent.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 * - solutionUniqueName: string (required)
 * - componentId: string (required) — GUID of the component to remove
 * - componentType: number (required) — component type code (e.g. 1=Entity, 26=Workflow, 61=WebResource)
 */
export const POST = withRouteTemplate(async ({ request, session }) => {
  try {
    const parsed = DataverseRemoveComponentSchema.safeParse(await request.json())
    if (!parsed.success) {
      return Response.json({ error: 'Invalid remove component request', issues: parsed.error.issues }, { status: 400 })
    }

    const { instanceUrl, solutionUniqueName, componentId, componentType } = parsed.data
    const accessToken = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')

    const removeRes = await fetch(`${base}/api/data/v9.2/RemoveSolutionComponent`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify({
        SolutionUniqueName: solutionUniqueName,
        ComponentId: componentId,
        ComponentType: componentType,
      }),
    })

    if (!removeRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.solution.remove-component',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'solution-component',
        targetId: componentId,
        details: { action: 'RemoveSolutionComponent', upstreamStatus: removeRes.status },
      })
      return Response.json({ error: 'Failed to remove solution component' }, { status: removeRes.status })
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.solution.remove-component',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'solution-component',
      targetId: componentId,
      details: { action: 'RemoveSolutionComponent', upstreamStatus: removeRes.status },
    })
    const cacheFresh = await invalidateSolutionCaches(session, instanceUrl)
    return Response.json({
      solutionUniqueName,
      componentId,
      componentType,
      instanceUrl,
      message: 'Component removed from solution successfully',
      cacheFresh,
    })
  } catch (error) {
    console.error(
      '[Remove Solution Component] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    throw error
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to remove solution component',
})
