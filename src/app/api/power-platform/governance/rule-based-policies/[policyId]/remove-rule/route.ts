import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'

import {
  NonEmptyStringSchema,
  PolicyRequestSchema,
  proxyRuleBasedPoliciesRequest,
} from '../../_shared'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

interface RouteContext {
  params: Promise<{ policyId: string }>
}

// Upstream: PATCH /governance/ruleBasedPolicies/{policyId}/removeRule
// Exposed as POST here because the semantic is an action (remove rule set(s))
// and a body is always required.
export async function POST(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const { policyId } = await context.params
  const idParsed = NonEmptyStringSchema.safeParse(policyId)
  if (!idParsed.success) {
    return NextResponse.json({ error: 'policyId is required' }, { status: 400 })
  }

  const body = await request.json().catch(() => null)
  const parsed = PolicyRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  // Removing a rule set is the act that stops a guardrail being enforced across
  // every environment the policy is assigned to, and the ids are the only thing
  // that identifies which guardrail was dropped.
  const ruleSetIds = (parsed.data.ruleSets ?? []).map((ruleSet) => ruleSet.id)
  const auditBase = {
    request,
    session,
    operation: 'power_platform_rule_based_policy_remove_rule',
    service: 'power-platform',
    targetType: 'ruleBasedPolicy',
    targetId: idParsed.data,
  } as const

  try {
    // The shared proxy returns upstream failures instead of throwing.
    const response = await proxyRuleBasedPoliciesRequest({
      method: 'PATCH',
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(idParsed.data)}/removeRule`,
      body: parsed.data,
    })

    if (!response.ok) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: response.status, message: 'Upstream rejected rule set removal' },
        details: { policyId: idParsed.data, ruleSetIds },
      })
    } else {
      await logSensitiveActionSuccess({
        ...auditBase,
        details: { policyId: idParsed.data, ruleSetIds },
      })
    }

    return response
  } catch (error) {
    console.error('[Rule Based Policies] Remove rule error:', error)
    await logSensitiveActionFailure({
      ...auditBase,
      error,
      details: { policyId: idParsed.data, ruleSetIds },
    })
    return toClientError(error, {
      fallback: 'Failed to remove rule set from rule based policy',
      status: 500,
    })
  }
}
