import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { NextRequest, NextResponse } from 'next/server'
import { cache10min } from '@/lib/cache'
import {
  PolicyRequestSchema,
  proxyRuleBasedPoliciesRequest,
} from './_shared'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    return await proxyRuleBasedPoliciesRequest({
      method: 'GET',
      path: '/governance/ruleBasedPolicies',
    })
  } catch (error) {
    console.error('[Rule Based Policies] List error:', error)
    return toClientError(error, { fallback: "Failed to list rule based policies", status: 500 })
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
  const parsed = PolicyRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  // The rule set ids are the guardrails this policy will enforce; the policy
  // name is admin free text.
  const ruleSetIds = (parsed.data.ruleSets ?? []).map((ruleSet) => ruleSet.id)
  const auditBase = {
    request,
    session,
    operation: 'power_platform_rule_based_policy_create',
    service: 'power-platform',
    targetType: 'ruleBasedPolicy',
  } as const

  try {
    // `proxyRuleBasedPoliciesRequest` returns the upstream failure as a response
    // rather than throwing, so the catch below never sees a rejected create.
    const response = await proxyRuleBasedPoliciesRequest({
      method: 'POST',
      path: '/governance/ruleBasedPolicies',
      body: parsed.data,
    })

    if (!response.ok) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: response.status, message: 'Upstream rejected rule based policy create' },
        details: { ruleSetIds },
      })
    } else {
      await logSensitiveActionSuccess({ ...auditBase, details: { ruleSetIds } })
    }

    return response
  } catch (error) {
    console.error('[Rule Based Policies] Create error:', error)
    await logSensitiveActionFailure({ ...auditBase, error, details: { ruleSetIds } })
    return toClientError(error, { fallback: "Failed to create rule based policy", status: 500 })
  }
}
