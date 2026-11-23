import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { PowerPlatformBillingPolicyParamsSchema, PowerPlatformBillingPolicyUpdateBodySchema } from '@/lib/schemas/power-platform-writes'

const BILLING_POLICY_UPSTREAM = 'powerplatform/licensing/billingPolicies'

const API_VERSION = '2024-10-01'

interface RouteContext {
  params: Promise<{ policyId: string }>
}

async function getPowerPlatformTokenForUser(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  const token = await getPowerPlatformDelegatedToken({
    userAccessToken: accessToken,
    userIdToken: idToken,
    refreshToken,
  })

  if (!token) {
    throw new Error('Failed to obtain Power Platform access token')
  }

  return token
}

function buildUrl(path: string): string {
  const url = new URL(`https://api.powerplatform.com${path}`)
  url.searchParams.set('api-version', API_VERSION)
  return url.toString()
}

async function proxyBillingPolicyRequest(options: {
  method: 'GET' | 'PUT' | 'DELETE'
  path: string
  body?: unknown
}) {
  const token = await getPowerPlatformTokenForUser()
  const response = await fetch(buildUrl(options.path), {
    method: options.method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  })

  const contentType = response.headers.get('content-type') || ''
  const isJson = contentType.includes('application/json')
  const payload = isJson ? await response.json() : await response.text()

  if (!response.ok) {
    return NextResponse.json(
      {
        error: `Power Platform API error: ${response.statusText}`,
        details: payload,
      },
      { status: response.status }
    )
  }

  if (response.status === 204) {
    return new NextResponse(null, { status: 204 })
  }

  if (isJson) {
    return NextResponse.json(payload, { status: response.status })
  }

  return new NextResponse(typeof payload === 'string' ? payload : JSON.stringify(payload), {
    status: response.status,
    headers: {
      'Content-Type': contentType || 'application/json',
    },
  })
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const parsedParams = PowerPlatformBillingPolicyParamsSchema.safeParse(await context.params)
  if (!parsedParams.success) {
    return NextResponse.json({ error: 'policyId is required' }, { status: 400 })
  }
  const normalizedPolicyId = parsedParams.data.policyId

  try {
    return await proxyBillingPolicyRequest({
      method: 'GET',
      path: `/licensing/billingPolicies/${encodeURIComponent(normalizedPolicyId)}`,
    })
  } catch (error) {
    console.error('[Billing Policy API] Get error:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const parsedParams = PowerPlatformBillingPolicyParamsSchema.safeParse(await context.params)
  if (!parsedParams.success) {
    return NextResponse.json({ error: 'policyId is required' }, { status: 400 })
  }
  const normalizedPolicyId = parsedParams.data.policyId

  try {
    const parsed = PowerPlatformBillingPolicyUpdateBodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    // The portal exposes PATCH, but the 2024-10-01 upstream update is a PUT of
    // { name, status }. A billing policy decides which Azure subscription is
    // charged for pay-as-you-go Power Platform usage, so a change redirects real spend.
    const response = await proxyBillingPolicyRequest({
      method: 'PUT',
      path: `/licensing/billingPolicies/${encodeURIComponent(normalizedPolicyId)}`,
      body: parsed.data,
    })
    // The proxy returns a NextResponse for upstream failures rather than
    // throwing, so branch on status instead of relying on the catch below.
    if (!response.ok) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'PowerPlatformBillingPolicyUpdate',
        service: 'PowerPlatform',
        targetType: 'billingPolicy',
        targetId: normalizedPolicyId,
        error: { statusCode: response.status },
        details: {
          upstreamApi: BILLING_POLICY_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
          changedFields: Object.keys(parsed.data),
        },
      })
      return response
    }
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'PowerPlatformBillingPolicyUpdate',
      service: 'PowerPlatform',
      targetType: 'billingPolicy',
      targetId: normalizedPolicyId,
      details: {
        upstreamApi: BILLING_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
        changedFields: Object.keys(parsed.data),
      },
    })
    return response
  } catch (error) {
    console.error('[Billing Policy API] Update error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'PowerPlatformBillingPolicyUpdate',
      service: 'PowerPlatform',
      targetType: 'billingPolicy',
      targetId: normalizedPolicyId,
      error,
      details: {
        upstreamApi: BILLING_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const parsedParams = PowerPlatformBillingPolicyParamsSchema.safeParse(await context.params)
  if (!parsedParams.success) {
    return NextResponse.json({ error: 'policyId is required' }, { status: 400 })
  }
  const normalizedPolicyId = parsedParams.data.policyId

  try {
    const response = await proxyBillingPolicyRequest({
      method: 'DELETE',
      path: `/licensing/billingPolicies/${encodeURIComponent(normalizedPolicyId)}`,
    })
    if (!response.ok) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'PowerPlatformBillingPolicyDelete',
        service: 'PowerPlatform',
        targetType: 'billingPolicy',
        targetId: normalizedPolicyId,
        error: { statusCode: response.status },
        details: {
          upstreamApi: BILLING_POLICY_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
        },
      })
      return response
    }
    // Deleting the policy detaches every environment billed through it.
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'PowerPlatformBillingPolicyDelete',
      service: 'PowerPlatform',
      targetType: 'billingPolicy',
      targetId: normalizedPolicyId,
      details: {
        upstreamApi: BILLING_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
      },
    })
    return response
  } catch (error) {
    console.error('[Billing Policy API] Delete error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'PowerPlatformBillingPolicyDelete',
      service: 'PowerPlatform',
      targetType: 'billingPolicy',
      targetId: normalizedPolicyId,
      error,
      details: {
        upstreamApi: BILLING_POLICY_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}