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
  params: Promise<{ policyId: string; environmentId: string }>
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

  const { policyId, environmentId } = await context.params
  const policyParsed = NonEmptyStringSchema.safeParse(policyId)
  const environmentParsed = NonEmptyStringSchema.safeParse(environmentId)

  if (!policyParsed.success || !environmentParsed.success) {
    return NextResponse.json(
      { error: 'policyId and environmentId are required' },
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
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(policyParsed.data)}/environments/${encodeURIComponent(environmentParsed.data)}/assignments`,
      body: parsed.data,
    })

    // Early-return trap: the shared proxy *returns* a NextResponse carrying the
    // upstream status rather than throwing, so a bare try/catch would record a
    // rejected assignment as a success.
    const auditBase = {
      request,
      session,
      operation: 'Assign Power Platform rule-based policy to environment',
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: environmentParsed.data,
      details: { policyId: policyParsed.data, environmentId: environmentParsed.data },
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
    console.error('[Rule Based Policies] Create assignment for environment error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'Assign Power Platform rule-based policy to environment',
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: environmentParsed.data,
      error,
      details: { policyId: policyParsed.data, environmentId: environmentParsed.data },
    })
    return toClientError(error, { fallback: "Failed to create environment assignment", status: 500 })
  }
}

// There is deliberately no DELETE handler here. The whole
// `/governance/ruleBasedPolicies/{policyId}/environments/{environmentId}/assignments`
// sub-resource returns `RouteNotFound` for every verb on every supported
// api-version (2021-10-01-preview, 2022-03-01-preview, 2024-10-01,
// 2026-05-01-preview) even though the reference documents the POST above.
//
// Environment-scoped assignments are removed through the sibling
// environment-groups route, which the service implements as a generic scope
// route and which answers 204 for environment ids too.
