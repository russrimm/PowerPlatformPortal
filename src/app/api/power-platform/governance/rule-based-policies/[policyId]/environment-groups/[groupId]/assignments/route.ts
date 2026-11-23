import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'

import {
  NonEmptyStringSchema,
  PolicyAssignmentRequestSchema,
  proxyRuleBasedPoliciesRequest,
} from '../../../../_shared'

interface RouteContext {
  params: Promise<{ policyId: string; groupId: string }>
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

  const { policyId, groupId } = await context.params
  const policyParsed = NonEmptyStringSchema.safeParse(policyId)
  const groupParsed = NonEmptyStringSchema.safeParse(groupId)

  if (!policyParsed.success || !groupParsed.success) {
    return NextResponse.json(
      { error: 'policyId and groupId are required' },
      { status: 400 }
    )
  }

  const body = await request.json().catch(() => null)
  const parsed = PolicyAssignmentRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  try {
    const response = await proxyRuleBasedPoliciesRequest({
      method: 'POST',
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(policyParsed.data)}/environmentGroups/${encodeURIComponent(groupParsed.data)}/assignments`,
      body: parsed.data,
    })

    // Early-return trap: the shared proxy *returns* a NextResponse carrying the
    // upstream status rather than throwing, so a bare try/catch would record a
    // rejected assignment as a success.
    const auditBase = {
      request,
      session,
      operation: 'Assign Power Platform rule-based policy to environment group',
      service: 'PowerPlatform',
      targetType: 'environmentGroup',
      targetId: groupParsed.data,
      details: { policyId: policyParsed.data, groupId: groupParsed.data },
    } as const

    if (response.ok) {
      await logSensitiveActionSuccess(auditBase)
    } else {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: response.status, message: response.statusText },
      })
    }

    return response
  } catch (error) {
    console.error('[Rule Based Policies] Create assignment for environment group error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'Assign Power Platform rule-based policy to environment group',
      service: 'PowerPlatform',
      targetType: 'environmentGroup',
      targetId: groupParsed.data,
      error,
      details: { policyId: policyParsed.data, groupId: groupParsed.data },
    })
    return toClientError(error, { fallback: "Failed to create environment group assignment", status: 500 })
  }
}

// Upstream: DELETE /governance/ruleBasedPolicies/{policyId}/environmentGroups/{scopeId}/assignments
//
// The 2024-10-01 reference documents only the POST (create) operation on this
// path, but the service also accepts DELETE and answers 204 No Content — the
// same undocumented-but-supported verb this app already relies on to delete a
// rule-based policy. Verified against api-versions 2021-10-01-preview,
// 2022-03-01-preview, 2024-10-01 and 2026-05-01-preview.
//
// Despite the `environmentGroups` segment this is a generic scope route: it
// also removes environment-scoped assignments, and the service's own conflict
// message calls any scope id an "environment group". The documented
// `/environments/{environmentId}/assignments` sub-resource returns
// `RouteNotFound` for every verb, so the client sends both scopes here.
//
// Note the asymmetry: DELETE accepts any scope id, but POST validates the id as
// a real environment group. Removing an environment-scoped assignment is
// therefore not reversible through this API.
//
// Unassigning is the only way to stop a policy being enforced on one scope
// without removing the rule set from the policy, which would affect every other
// scope the policy is assigned to.
export async function DELETE(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const { policyId, groupId } = await context.params
  const policyParsed = NonEmptyStringSchema.safeParse(policyId)
  const groupParsed = NonEmptyStringSchema.safeParse(groupId)

  if (!policyParsed.success || !groupParsed.success) {
    return NextResponse.json({ error: 'policyId and groupId are required' }, { status: 400 })
  }

  const auditBase = {
    request,
    session,
    operation: 'Remove Power Platform rule-based policy assignment from environment group',
    service: 'PowerPlatform',
    targetType: 'environmentGroup',
    targetId: groupParsed.data,
    details: { policyId: policyParsed.data, groupId: groupParsed.data },
  } as const

  try {
    // The shared proxy returns upstream failures instead of throwing, so branch
    // on the status rather than relying on the catch.
    const response = await proxyRuleBasedPoliciesRequest({
      method: 'DELETE',
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(policyParsed.data)}/environmentGroups/${encodeURIComponent(groupParsed.data)}/assignments`,
    })

    if (response.ok) {
      await logSensitiveActionSuccess(auditBase)
    } else {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: response.status, message: response.statusText },
      })
    }

    return response
  } catch (error) {
    console.error('[Rule Based Policies] Delete assignment for environment group error:', error)
    await logSensitiveActionFailure({ ...auditBase, error })
    return toClientError(error, {
      fallback: 'Failed to remove environment group assignment',
      status: 500,
    })
  }
}
