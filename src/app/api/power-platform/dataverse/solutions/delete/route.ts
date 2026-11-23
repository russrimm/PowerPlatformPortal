import { NextResponse } from 'next/server'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { invalidateSolutionCaches } from '@/lib/power-platform/solutionCache.server'
import { DataverseSolutionDeleteSchema } from '@/lib/schemas/dataverseDestructive'
import { logSensitiveAction } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/delete
 *
 * Permanently deletes a solution from a Dataverse environment using the Dataverse Web API.
 *
 * Body (JSON):
 * - instanceUrl: string (required) — Dataverse org URL
 * - solutionId:  string (required) — GUID of the solution (solutionid field)
 * - solutionName: string (required) — Unique name or friendly name for audit logging
 */
export const POST = withRouteTemplate(async ({ request, session }) => {
  try {
    const parsed = DataverseSolutionDeleteSchema.safeParse(await request.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid solution delete request', issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { instanceUrl, solutionId, solutionName } = parsed.data
    const accessToken = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')

    const deleteRes = await fetch(
      `${base}/api/data/v9.2/solutions(${solutionId})`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
        },
      }
    )

    if (!deleteRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.solution.delete',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'solution',
        targetId: solutionId,
        details: { action: 'delete', upstreamStatus: deleteRes.status },
      })
      return NextResponse.json(
        { error: 'Failed to delete solution' },
        { status: deleteRes.status }
      )
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.solution.delete',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'solution',
      targetId: solutionId,
      details: { action: 'delete', upstreamStatus: deleteRes.status },
    })
    const cacheFresh = await invalidateSolutionCaches(session, instanceUrl)
    return NextResponse.json({ success: true, solutionId, solutionName, cacheFresh })
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) throw error
    console.error(
      '[Solution Delete] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    return NextResponse.json({ error: 'Failed to delete solution' }, { status: 500 })
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to delete solution',
})
