import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'

import { cache10min } from '@/lib/cache'
import {
  NonEmptyStringSchema,
  PolicyRequestSchema,
  proxyRuleBasedPoliciesRequest,
} from '../_shared'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

const RULE_POLICY_UPSTREAM = 'powerplatform/governance/ruleBasedPolicies'

interface RouteContext {
  params: Promise<{ policyId: string }>
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { policyId } = await context.params
  const idParsed = NonEmptyStringSchema.safeParse(policyId)
  if (!idParsed.success) {
    return NextResponse.json({ error: 'policyId is required' }, { status: 400 })
  }

  try {
    return await proxyRuleBasedPoliciesRequest({
      method: 'GET',
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(idParsed.data)}`,
    })
  } catch (error) {
    console.error('[Rule Based Policies] Get by id error:', error)
    return toClientError(error, { fallback: "Failed to retrieve rule based policy", status: 500 })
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

  try {
    const response = await proxyRuleBasedPoliciesRequest({
      method: 'PUT',
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(idParsed.data)}`,
      body: parsed.data,
    })
    // The shared proxy returns a NextResponse for upstream failures instead of
    // throwing, so branch on the status rather than relying on the catch.
    if (!response.ok) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'PowerPlatformRuleBasedPolicyReplace',
        service: 'PowerPlatform',
        targetType: 'ruleBasedPolicy',
        targetId: idParsed.data,
        error: { statusCode: response.status },
        details: {
          upstreamApi: RULE_POLICY_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
        },
      })
      return response
    }
    // Rule-based policies are the governance guardrails applied to environment
    // groups; replacing one changes what makers are allowed to do.
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'PowerPlatformRuleBasedPolicyReplace',
      service: 'PowerPlatform',
      targetType: 'ruleBasedPolicy',
      targetId: idParsed.data,
      details: {
        upstreamApi: RULE_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
        changedFields: Object.keys(parsed.data as Record<string, unknown>),
      },
    })
    return response
  } catch (error) {
    console.error('[Rule Based Policies] Update by id error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'PowerPlatformRuleBasedPolicyReplace',
      service: 'PowerPlatform',
      targetType: 'ruleBasedPolicy',
      targetId: idParsed.data,
      error,
      details: {
        upstreamApi: RULE_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: "Failed to update rule based policy", status: 500 })
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse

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

  try {
    const response = await proxyRuleBasedPoliciesRequest({
      method: 'PATCH',
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(idParsed.data)}`,
      body: parsed.data,
    })
    if (!response.ok) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'PowerPlatformRuleBasedPolicyUpdate',
        service: 'PowerPlatform',
        targetType: 'ruleBasedPolicy',
        targetId: idParsed.data,
        error: { statusCode: response.status },
        details: {
          upstreamApi: RULE_POLICY_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
        },
      })
      return response
    }
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'PowerPlatformRuleBasedPolicyUpdate',
      service: 'PowerPlatform',
      targetType: 'ruleBasedPolicy',
      targetId: idParsed.data,
      details: {
        upstreamApi: RULE_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
        changedFields: Object.keys(parsed.data as Record<string, unknown>),
      },
    })
    return response
  } catch (error) {
    console.error('[Rule Based Policies] Patch by id error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'PowerPlatformRuleBasedPolicyUpdate',
      service: 'PowerPlatform',
      targetType: 'ruleBasedPolicy',
      targetId: idParsed.data,
      error,
      details: {
        upstreamApi: RULE_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: 'Failed to patch rule based policy', status: 500 })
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

  const { policyId } = await context.params
  const idParsed = NonEmptyStringSchema.safeParse(policyId)
  if (!idParsed.success) {
    return NextResponse.json({ error: 'policyId is required' }, { status: 400 })
  }

  try {
    const response = await proxyRuleBasedPoliciesRequest({
      method: 'DELETE',
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(idParsed.data)}`,
    })
    if (!response.ok) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'PowerPlatformRuleBasedPolicyDelete',
        service: 'PowerPlatform',
        targetType: 'ruleBasedPolicy',
        targetId: idParsed.data,
        error: { statusCode: response.status },
        details: {
          upstreamApi: RULE_POLICY_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
        },
      })
      return response
    }
    // Deleting the policy removes the guardrail entirely.
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'PowerPlatformRuleBasedPolicyDelete',
      service: 'PowerPlatform',
      targetType: 'ruleBasedPolicy',
      targetId: idParsed.data,
      details: {
        upstreamApi: RULE_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
      },
    })
    return response
  } catch (error) {
    console.error('[Rule Based Policies] Delete by id error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'PowerPlatformRuleBasedPolicyDelete',
      service: 'PowerPlatform',
      targetType: 'ruleBasedPolicy',
      targetId: idParsed.data,
      error,
      details: {
        upstreamApi: RULE_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: "Failed to delete rule based policy", status: 500 })
  }
}
