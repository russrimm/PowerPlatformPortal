import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { validateCsrf } from '@/lib/csrf'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'

import { cache10min } from '@/lib/cache'
import {
  NonEmptyStringSchema,
  RuleSetSchema,
  proxyGovernanceRequest,
} from '../../../../_shared'

interface RouteContext {
  params: Promise<{ environmentId: string; groupId: string }>
}

const PathParamsSchema = z.object({
  environmentId: NonEmptyStringSchema,
  groupId: NonEmptyStringSchema,
})

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const rawParams = await context.params
  const parsed = PathParamsSchema.safeParse(rawParams)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid environmentId or groupId', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  const { environmentId, groupId } = parsed.data

  try {
    return await proxyGovernanceRequest({
      method: 'GET',
      path: `/governance/environments/${encodeURIComponent(environmentId)}/environmentGroups/${encodeURIComponent(groupId)}/ruleSets`,
    })
  } catch (error) {
    console.error('[Rule Sets] Get error:', error)
    return toClientError(error, { fallback: "Failed to get governance rule set", status: 500 })
  }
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

  const rawParams = await context.params
  const parsedParams = PathParamsSchema.safeParse(rawParams)
  if (!parsedParams.success) {
    return NextResponse.json(
      { error: 'Invalid environmentId or groupId', details: parsedParams.error.flatten() },
      { status: 400 }
    )
  }

  const body = await request.json().catch(() => null)
  const parsedBody = RuleSetSchema.safeParse(body)
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsedBody.error.flatten() },
      { status: 400 }
    )
  }

  const { environmentId, groupId } = parsedParams.data

  const auditBase = {
    request,
    session,
    operation: 'power_platform.governance.rule_set.create',
    service: 'power-platform' as const,
    targetType: 'governance-rule-set',
    targetId: groupId,
  }
  // Rule-set bodies are policy content, so record which fields were supplied
  // rather than their values.
  const auditDetails = {
    environmentId,
    groupId,
    changedFields: Object.keys(parsedBody.data as Record<string, unknown>),
  }

  try {
    // proxyGovernanceRequest RETURNS an error response on a non-2xx upstream
    // instead of throwing, so the catch alone would log a false success.
    const upstream = await proxyGovernanceRequest({
      method: 'POST',
      path: `/governance/environments/${encodeURIComponent(environmentId)}/environmentGroups/${encodeURIComponent(groupId)}/ruleSets`,
      body: parsedBody.data,
    })

    if (upstream.ok) {
      await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    } else {
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${upstream.status}`),
        details: { ...auditDetails, upstreamStatus: upstream.status },
      })
    }
    return upstream
  } catch (error) {
    console.error('[Rule Sets] Create error:', error)
    await logSensitiveActionFailure({ ...auditBase, error, details: auditDetails })
    return toClientError(error, { fallback: "Failed to create governance rule set", status: 500 })
  }
}
