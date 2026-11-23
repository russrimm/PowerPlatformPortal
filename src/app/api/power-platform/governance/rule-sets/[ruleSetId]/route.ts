import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'

import { NonEmptyStringSchema, proxyGovernanceRequest } from '../_shared'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

const RULE_SET_UPSTREAM = 'powerplatform/governance/ruleSets'

interface RouteContext {
  params: Promise<{ ruleSetId: string }>
}

const PathParamsSchema = z.object({
  ruleSetId: NonEmptyStringSchema,
})

export async function DELETE(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const rawParams = await context.params
  const parsed = PathParamsSchema.safeParse(rawParams)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid ruleSetId', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  const { ruleSetId } = parsed.data

  try {
    const response = await proxyGovernanceRequest({
      method: 'DELETE',
      path: `/governance/ruleSets/${encodeURIComponent(ruleSetId)}`,
    })
    // The shared proxy returns a NextResponse on upstream failure rather than
    // throwing, so branch on status instead of relying on the catch.
    if (!response.ok) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'PowerPlatformGovernanceRuleSetDelete',
        service: 'PowerPlatform',
        targetType: 'governanceRuleSet',
        targetId: ruleSetId,
        error: { statusCode: response.status },
        details: {
          upstreamApi: RULE_SET_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
        },
      })
      return response
    }
    // A rule set is the collection of governance rules a policy enforces;
    // deleting it removes those rules from every policy that referenced them.
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'PowerPlatformGovernanceRuleSetDelete',
      service: 'PowerPlatform',
      targetType: 'governanceRuleSet',
      targetId: ruleSetId,
      details: {
        upstreamApi: RULE_SET_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
      },
    })
    return response
  } catch (error) {
    console.error('[Rule Sets] Delete error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'PowerPlatformGovernanceRuleSetDelete',
      service: 'PowerPlatform',
      targetType: 'governanceRuleSet',
      targetId: ruleSetId,
      error,
      details: {
        upstreamApi: RULE_SET_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: "Failed to delete governance rule set", status: 500 })
  }
}
