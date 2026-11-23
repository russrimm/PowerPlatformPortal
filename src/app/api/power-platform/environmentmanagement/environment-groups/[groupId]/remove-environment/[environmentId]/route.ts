import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { GUID_RE } from '@/lib/validators'

import {
  NonEmptyStringSchema,
  proxyEnvironmentGroupsRequest,
} from '../../../_shared'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

interface RouteContext {
  params: Promise<{ groupId: string; environmentId: string }>
}

export async function POST(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const { groupId, environmentId } = await context.params
  const parsedGroupId = NonEmptyStringSchema.safeParse(groupId)
  const parsedEnvironmentId = NonEmptyStringSchema.safeParse(environmentId)

  if (!parsedGroupId.success || !GUID_RE.test(parsedGroupId.data)) {
    return NextResponse.json({ error: 'Invalid groupId (must be a GUID)' }, { status: 400 })
  }
  if (!parsedEnvironmentId.success || !GUID_RE.test(parsedEnvironmentId.data)) {
    return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
  }

  const auditBase = {
    request,
    session,
    operation: 'powerplatform.environmentGroup.removeEnvironment',
    service: 'power-platform' as const,
    targetType: 'environment_group',
    targetId: parsedGroupId.data,
  }
  const auditDetails: Record<string, unknown> = {
    groupId: parsedGroupId.data,
    environmentId: parsedEnvironmentId.data,
  }

  try {
    // proxyEnvironmentGroupsRequest RETURNS an error response on !ok instead of
    // throwing, so the catch below never sees an upstream failure.
    const upstream = await proxyEnvironmentGroupsRequest({
      method: 'POST',
      path: `/environmentmanagement/environmentGroups/${encodeURIComponent(parsedGroupId.data)}/removeEnvironment/${encodeURIComponent(parsedEnvironmentId.data)}`,
    })

    if (upstream.ok) {
      await logSensitiveActionSuccess({
        ...auditBase,
        details: { ...auditDetails, upstreamStatus: upstream.status },
      })
    } else if (upstream.status !== 401) {
      // A 401 from the proxy is the delegated-reauth prompt, not a failed
      // administrative action.
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${upstream.status}`),
        details: { ...auditDetails, upstreamStatus: upstream.status },
      })
    }

    return upstream
  } catch (error) {
    console.error('[Environment Groups] Remove environment error:', error)
    await logSensitiveActionFailure({ ...auditBase, error, details: auditDetails })
    return toClientError(error, { fallback: "Failed to remove environment from group", status: 500 })
  }
}
