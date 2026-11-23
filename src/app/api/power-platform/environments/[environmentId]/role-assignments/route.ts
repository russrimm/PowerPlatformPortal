import { NextRequest, NextResponse } from 'next/server'

import { logSensitiveAction } from '@/lib/securityAudit'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { GUID_RE } from '@/lib/validators'
import {
  proxyRbacRequest,
  RoleAssignmentCreateSchema,
  RoleAssignmentQuerySchema,
} from '../../../role-assignments/_shared'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface RouteContext {
  params: Promise<{ environmentId: string }>
}

/**
 * GET /api/power-platform/environments/[environmentId]/role-assignments
 *
 * Lists role assignments for the specified environment.
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/authorization/role-based-access-control/list-environment-role-assignments
 */
export const GET = withRouteTemplate(async ({ request, params }) => {
  const context = params as RouteContext
  const { environmentId } = await context.params
  const normalizedEnvId = environmentId?.trim()
  if (!normalizedEnvId || !GUID_RE.test(normalizedEnvId)) {
    return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
  }

  const nextRequest = request as NextRequest
  const { searchParams } = new URL(nextRequest.url)
  const top = searchParams.get('$top') || undefined
  const filter = searchParams.get('$filter') || undefined

  const parsed = RoleAssignmentQuerySchema.safeParse({ top, filter })
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid query parameters', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  const queryParams = new URLSearchParams()
  if (parsed.data.top) queryParams.set('$top', parsed.data.top)
  if (parsed.data.filter) queryParams.set('$filter', parsed.data.filter)

  return await proxyRbacRequest({
    method: 'GET',
    path: `/authorization/environments/${encodeURIComponent(normalizedEnvId)}/roleAssignments`,
    query: queryParams,
  })
}, {
  permission: 'rbac.view',
  errorMessage: 'Error listing environment role assignments',
})

/**
 * POST /api/power-platform/environments/[environmentId]/role-assignments
 *
 * Creates a new role assignment for the specified environment.
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/authorization/role-based-access-control/create-environment-role-assignment
 */
export const POST = withRouteTemplate(async ({ request, session, params }) => {
  const context = params as RouteContext
  const { environmentId } = await context.params
  const normalizedEnvId = environmentId?.trim()
  if (!normalizedEnvId || !GUID_RE.test(normalizedEnvId)) {
    return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
  }

  const nextRequest = request as NextRequest
  const body = await nextRequest.json().catch(() => null)
  const parsed = RoleAssignmentCreateSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  const response = await proxyRbacRequest({
    method: 'POST',
    path: `/authorization/environments/${encodeURIComponent(normalizedEnvId)}/roleAssignments`,
    body: parsed.data,
  })

  await logSensitiveAction({
    request,
    session,
    operation: 'role-assignment.create',
    service: 'power-platform',
    resultStatus: response.ok ? 'success' : 'failure',
    targetType: 'environment-role-assignment',
    targetId: parsed.data?.roleDefinitionId || undefined,
    details: {
      environmentId: normalizedEnvId,
      responseStatus: response.status,
    },
  })

  return response
}, {
  requireCsrf: true,
  permission: 'rbac.manage',
  errorMessage: 'Error creating environment role assignment',
})
