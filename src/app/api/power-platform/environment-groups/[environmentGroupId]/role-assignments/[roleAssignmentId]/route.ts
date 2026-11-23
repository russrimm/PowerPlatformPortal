import { NextRequest, NextResponse } from 'next/server'

import { logSensitiveAction } from '@/lib/securityAudit'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { GUID_RE } from '@/lib/validators'
import { proxyRbacRequest } from '../../../../role-assignments/_shared'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface RouteContext {
  params: Promise<{ environmentGroupId: string; roleAssignmentId: string }>
}

/**
 * DELETE /api/power-platform/environment-groups/[environmentGroupId]/role-assignments/[roleAssignmentId]
 *
 * Deletes a role assignment by ID for the specified environment group.
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/authorization/role-based-access-control/delete-environment-group-role-assignment
 */
export const DELETE = withRouteTemplate(async ({ request, session, params }) => {
  const context = params as RouteContext
  const { environmentGroupId, roleAssignmentId } = await context.params
  const normalizedGroupId = environmentGroupId?.trim()
  const normalizedAssignmentId = roleAssignmentId?.trim()

  if (!normalizedGroupId || !GUID_RE.test(normalizedGroupId)) {
    return NextResponse.json({ error: 'Invalid environmentGroupId (must be a GUID)' }, { status: 400 })
  }
  if (!normalizedAssignmentId || !GUID_RE.test(normalizedAssignmentId)) {
    return NextResponse.json({ error: 'Invalid roleAssignmentId (must be a GUID)' }, { status: 400 })
  }

  const response = await proxyRbacRequest({
    method: 'DELETE',
    path: `/authorization/environmentGroups/${encodeURIComponent(normalizedGroupId)}/roleAssignments/${encodeURIComponent(normalizedAssignmentId)}`,
  })

  await logSensitiveAction({
    request,
    session,
    operation: 'role-assignment.delete',
    service: 'power-platform',
    resultStatus: response.ok ? 'success' : 'failure',
    targetType: 'environment-group-role-assignment',
    targetId: normalizedAssignmentId,
    details: {
      environmentGroupId: normalizedGroupId,
      responseStatus: response.status,
    },
  })

  return response
}, {
  requireCsrf: true,
  permission: 'rbac.manage',
  errorMessage: 'Error deleting environment group role assignment',
})
