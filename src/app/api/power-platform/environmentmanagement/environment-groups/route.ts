import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'

import { cache10min } from '@/lib/cache'
import {
  EnvironmentGroupWriteSchema,
  proxyEnvironmentGroupsRequest,
} from './_shared'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    return await proxyEnvironmentGroupsRequest({
      method: 'GET',
      path: '/environmentmanagement/environmentGroups',
    })
  } catch (error) {
    console.error('[Environment Groups] List error:', error)
    return toClientError(error, { fallback: "Failed to list environment groups", status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const body = await request.json().catch(() => null)
  const parsed = EnvironmentGroupWriteSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  try {
    // proxyEnvironmentGroupsRequest RETURNS an error response on !ok instead of
    // throwing, so the catch below never sees an upstream failure.
    const upstream = await proxyEnvironmentGroupsRequest({
      method: 'POST',
      path: '/environmentmanagement/environmentGroups',
      body: parsed.data,
    })

    // The body is a passthrough record, so only field names are recorded.
    // parentGroupId is structural (it decides where the group lands in the
    // hierarchy) and is recorded by value.
    const auditDetails: Record<string, unknown> = {
      payloadFields: Object.keys(parsed.data).sort(),
      parentGroupId: parsed.data.parentGroupId,
      upstreamStatus: upstream.status,
    }
    const auditBase = {
      request,
      session,
      operation: 'powerplatform.environmentGroup.create',
      service: 'power-platform' as const,
      targetType: 'environment_group',
    }

    if (upstream.ok) {
      const created = (await upstream
        .clone()
        .json()
        .catch(() => null)) as { id?: string } | null
      await logSensitiveActionSuccess({
        ...auditBase,
        targetId: created?.id,
        details: { ...auditDetails, createdId: created?.id },
      })
    } else if (upstream.status !== 401) {
      // A 401 from the proxy is the delegated-reauth prompt, not a failed
      // administrative action.
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${upstream.status}`),
        details: auditDetails,
      })
    }

    return upstream
  } catch (error) {
    console.error('[Environment Groups] Create error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'powerplatform.environmentGroup.create',
      service: 'power-platform',
      targetType: 'environment_group',
      error,
      details: { payloadFields: Object.keys(parsed.data).sort() },
    })
    return toClientError(error, { fallback: "Failed to create environment group", status: 500 })
  }
}
