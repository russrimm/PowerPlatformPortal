import { NextResponse } from 'next/server'

import { logSensitiveAction } from '@/lib/securityAudit'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { RoleAssignmentIdParamsSchema } from '@/lib/schemas/power-platform-admin'

import { proxyRbacRequest } from '../_shared'

// withRouteTemplate forwards Next's route context `params`, which is the promise itself.
export const DELETE = withRouteTemplate(async ({ request, session, params }) => {
  const parsedParams = RoleAssignmentIdParamsSchema.safeParse(await (params as Promise<unknown>))
  if (!parsedParams.success) {
    return NextResponse.json({ error: 'roleAssignmentId is required' }, { status: 400 })
  }
  const normalizedId = parsedParams.data.roleAssignmentId

  const response = await proxyRbacRequest({
    method: 'DELETE',
    path: `/authorization/roleAssignments/${encodeURIComponent(normalizedId)}`,
  })

  await logSensitiveAction({
    request,
    session,
    operation: 'role-assignment.delete',
    service: 'power-platform',
    resultStatus: response.ok ? 'success' : 'failure',
    targetType: 'role-assignment',
    targetId: normalizedId,
    details: {
      responseStatus: response.status,
    },
  })

  return response
}, {
  requireCsrf: true,
  permission: 'rbac.manage',
  errorMessage: 'Error deleting role assignment',
})
