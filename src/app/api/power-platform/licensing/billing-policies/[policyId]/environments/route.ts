import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { cache10min } from '@/lib/cache'

const API_VERSION = '2024-10-01'

interface RouteContext {
  params: Promise<{ policyId: string }>
}

const MutateSchema = z.object({
  action: z.enum(['add', 'remove']),
  environmentIds: z.array(z.string().trim().min(1)).min(1),
})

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

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { policyId } = await context.params
  const normalizedPolicyId = policyId?.trim()
  if (!normalizedPolicyId) {
    return NextResponse.json({ error: 'policyId is required' }, { status: 400 })
  }

  try {
    const token = await getPowerPlatformTokenForUser()
    const response = await fetch(
      buildUrl(`/licensing/billingPolicies/${encodeURIComponent(normalizedPolicyId)}/environments`),
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      }
    )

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

    if (isJson) {
      return NextResponse.json(payload, { status: response.status })
    }

    return new NextResponse(typeof payload === 'string' ? payload : JSON.stringify(payload), {
      status: response.status,
      headers: {
        'Content-Type': contentType || 'application/json',
      },
    })
  } catch (error) {
    console.error('[Billing Policy Environments API] List error:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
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

  const { policyId } = await context.params
  const normalizedPolicyId = policyId?.trim()
  if (!normalizedPolicyId) {
    return NextResponse.json({ error: 'policyId is required' }, { status: 400 })
  }

  try {
    const body = await request.json().catch(() => null)
    const parsed = MutateSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const token = await getPowerPlatformTokenForUser()
    const operation = parsed.data.action === 'add' ? 'add' : 'remove'

    const response = await fetch(
      buildUrl(`/licensing/billingPolicies/${encodeURIComponent(normalizedPolicyId)}/environments/${operation}`),
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ environmentIds: parsed.data.environmentIds }),
      }
    )

    const contentType = response.headers.get('content-type') || ''
    const isJson = contentType.includes('application/json')
    const payload = isJson ? await response.json() : await response.text()

    // Early-return trap: a non-2xx upstream is returned rather than thrown, so
    // the response is inspected explicitly. Attaching an environment to a
    // billing policy redirects who pays for its pay-as-you-go consumption, and
    // detaching it can stop metered capabilities working, so both directions
    // are recorded.
    const auditBase = {
      request,
      session,
      operation:
        parsed.data.action === 'add'
          ? 'Attach environments to Power Platform billing policy'
          : 'Detach environments from Power Platform billing policy',
      service: 'PowerPlatform',
      targetType: 'billingPolicy',
      targetId: normalizedPolicyId,
      details: {
        action: parsed.data.action,
        affectedCount: parsed.data.environmentIds.length,
      },
    } as const

    if (!response.ok) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: response.status, message: response.statusText },
      })
      return NextResponse.json(
        {
          error: `Power Platform API error: ${response.statusText}`,
          details: payload,
        },
        { status: response.status }
      )
    }

    await logSensitiveActionSuccess(auditBase)

    if (isJson) {
      return NextResponse.json(payload, { status: response.status })
    }

    return NextResponse.json({ success: true }, { status: response.status })
  } catch (error) {
    console.error('[Billing Policy Environments API] Mutation error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'Change Power Platform billing policy environments',
      service: 'PowerPlatform',
      targetType: 'billingPolicy',
      targetId: normalizedPolicyId,
      error,
    })
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}
