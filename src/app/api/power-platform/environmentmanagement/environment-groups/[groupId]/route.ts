import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { GUID_RE } from '@/lib/validators'

import { cache10min } from '@/lib/cache'
import {
  EnvironmentGroupWriteSchema,
  NonEmptyStringSchema,
  proxyEnvironmentGroupsRequest,
} from '../_shared'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

const ENV_GROUP_UPSTREAM = 'powerplatform/environmentmanagement/environmentGroups'

interface RouteContext {
  params: Promise<{ groupId: string }>
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { groupId } = await context.params
  const parsedGroupId = NonEmptyStringSchema.safeParse(groupId)
  if (!parsedGroupId.success || !GUID_RE.test(parsedGroupId.data)) {
    return NextResponse.json({ error: 'Invalid groupId (must be a GUID)' }, { status: 400 })
  }

  try {
    return await proxyEnvironmentGroupsRequest({
      method: 'GET',
      path: `/environmentmanagement/environmentGroups/${encodeURIComponent(parsedGroupId.data)}`,
    })
  } catch (error) {
    console.error('[Environment Groups] Get by id error:', error)
    return toClientError(error, { fallback: "Failed to get environment group", status: 500 })
  }
}

export async function PUT(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const { groupId } = await context.params
  const parsedGroupId = NonEmptyStringSchema.safeParse(groupId)
  if (!parsedGroupId.success || !GUID_RE.test(parsedGroupId.data)) {
    return NextResponse.json({ error: 'Invalid groupId (must be a GUID)' }, { status: 400 })
  }

  const body = await request.json().catch(() => null)
  const parsedBody = EnvironmentGroupWriteSchema.safeParse(body)
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsedBody.error.flatten() },
      { status: 400 }
    )
  }

  try {
    // Environment groups are the unit that rule-based governance policies bind
    // to, so replacing one changes which environments a guardrail covers.
    const response = await proxyEnvironmentGroupsRequest({
      method: 'PUT',
      path: `/environmentmanagement/environmentGroups/${encodeURIComponent(parsedGroupId.data)}`,
      body: parsedBody.data,
    })
    // The shared proxy returns a NextResponse on upstream failure rather than
    // throwing, so branch on status instead of relying on the catch.
    if (!response.ok) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'PowerPlatformEnvironmentGroupUpdate',
        service: 'PowerPlatform',
        targetType: 'environmentGroup',
        targetId: parsedGroupId.data,
        error: { statusCode: response.status },
        details: {
          upstreamApi: ENV_GROUP_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
          changedFields: Object.keys(parsedBody.data as Record<string, unknown>),
        },
      })
      return response
    }
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'PowerPlatformEnvironmentGroupUpdate',
      service: 'PowerPlatform',
      targetType: 'environmentGroup',
      targetId: parsedGroupId.data,
      details: {
        upstreamApi: ENV_GROUP_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
        changedFields: Object.keys(parsedBody.data as Record<string, unknown>),
      },
    })
    return response
  } catch (error) {
    console.error('[Environment Groups] Update error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'PowerPlatformEnvironmentGroupUpdate',
      service: 'PowerPlatform',
      targetType: 'environmentGroup',
      targetId: parsedGroupId.data,
      error,
      details: {
        upstreamApi: ENV_GROUP_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: "Failed to update environment group", status: 500 })
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const { groupId } = await context.params
  const parsedGroupId = NonEmptyStringSchema.safeParse(groupId)
  if (!parsedGroupId.success || !GUID_RE.test(parsedGroupId.data)) {
    return NextResponse.json({ error: 'Invalid groupId (must be a GUID)' }, { status: 400 })
  }

  try {
    const response = await proxyEnvironmentGroupsRequest({
      method: 'DELETE',
      path: `/environmentmanagement/environmentGroups/${encodeURIComponent(parsedGroupId.data)}`,
    })
    if (!response.ok) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'PowerPlatformEnvironmentGroupDelete',
        service: 'PowerPlatform',
        targetType: 'environmentGroup',
        targetId: parsedGroupId.data,
        error: { statusCode: response.status },
        details: {
          upstreamApi: ENV_GROUP_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
        },
      })
      return response
    }
    // Deleting the group unbinds every governance policy attached to it.
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'PowerPlatformEnvironmentGroupDelete',
      service: 'PowerPlatform',
      targetType: 'environmentGroup',
      targetId: parsedGroupId.data,
      details: {
        upstreamApi: ENV_GROUP_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
      },
    })
    return response
  } catch (error) {
    console.error('[Environment Groups] Delete error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'PowerPlatformEnvironmentGroupDelete',
      service: 'PowerPlatform',
      targetType: 'environmentGroup',
      targetId: parsedGroupId.data,
      error,
      details: {
        upstreamApi: ENV_GROUP_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: "Failed to delete environment group", status: 500 })
  }
}
