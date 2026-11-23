import { NextRequest, NextResponse } from 'next/server'
import { logSensitiveAction } from '@/lib/securityAudit'
import { withRouteTemplate } from '@/lib/routeTemplate'
import {
  proxyRbacRequest,
  RoleAssignmentCreateSchema,
  RoleAssignmentQuerySchema,
} from './_shared'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/power-platform/role-assignments
 * 
 * Fetches Power Platform role-based access control (RBAC) assignments
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/authorization/role-based-access-control/list-role-assignments
 */
export const GET = withRouteTemplate(async ({ request }) => {
  const nextRequest = request as NextRequest
  const { searchParams } = new URL(nextRequest.url)
    const top = searchParams.get('$top') || undefined
    const filter = searchParams.get('$filter') || undefined

    const parsed = RoleAssignmentQuerySchema.safeParse({ top, filter })
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Invalid query parameters',
          details: parsed.error.flatten(),
        },
        { status: 400 }
      )
    }

    const queryParams = new URLSearchParams()
    if (parsed.data.top) {
      queryParams.set('$top', parsed.data.top)
    }
    if (parsed.data.filter) {
      queryParams.set('$filter', parsed.data.filter)
    }

  return await proxyRbacRequest({
    method: 'GET',
    path: '/authorization/roleAssignments',
    query: queryParams,
  })
}, {
  permission: 'rbac.view',
  errorMessage: 'Error listing role assignments',
})

export const POST = withRouteTemplate(async ({ request, session }) => {
  const nextRequest = request as NextRequest
  const body = await nextRequest.json().catch(() => null)
    const parsed = RoleAssignmentCreateSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Invalid request body',
          details: parsed.error.flatten(),
        },
        { status: 400 }
      )
    }

  const response = await proxyRbacRequest({
    method: 'POST',
    path: '/authorization/roleAssignments',
    body: parsed.data,
  })

  await logSensitiveAction({
    request,
    session,
    operation: 'role-assignment.create',
    service: 'power-platform',
    resultStatus: response.ok ? 'success' : 'failure',
    targetType: 'role-assignment',
    targetId: parsed.data?.roleDefinitionId || undefined,
    details: {
      responseStatus: response.status,
    },
  })

  return response
}, {
  requireCsrf: true,
  permission: 'rbac.manage',
  errorMessage: 'Error creating role assignment',
})
