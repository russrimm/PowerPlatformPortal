/**
 * Power Platform Billing Policies API Route
 * 
 * Retrieves billing policies that link Power Platform environments to Azure subscriptions.
 * 
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/billing-policy/list-billing-policies
 * 
 * @route GET /api/power-platform/licensing/billing-policies
 * @returns {Object} Billing policies data from Power Platform API
 *
 * Creates a billing policy (billing plan) tied to an Azure subscription and resource group.
 *
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/billing-policy/create-billing-policy
 *
 * @route POST /api/power-platform/licensing/billing-policies
 */

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { NextRequest } from 'next/server'
import { cache10min, invalidateCacheScope, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { PowerPlatformBillingPolicyCreateBodySchema } from '@/lib/schemas/power-platform-writes'

export const runtime = 'nodejs'

const BILLING_POLICIES_CACHE_PREFIX = 'pp:billing-policies'
const BILLING_POLICIES_URL = 'https://api.powerplatform.com/licensing/billingPolicies?api-version=2024-10-01'

async function getPowerPlatformTokenForUser(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  const ppToken = await getPowerPlatformDelegatedToken({
    userAccessToken: accessToken,
    userIdToken: idToken,
    refreshToken,
  })

  if (!ppToken) {
    throw new Error('Failed to obtain Power Platform access token')
  }

  return ppToken
}

export async function GET() {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Token must be acquired outside cache (uses cookies internally)
    const ppToken = await getPowerPlatformTokenForUser()

    // Cache the API call using the already-acquired token
    const data = await cache10min(scopeCacheKey(BILLING_POLICIES_CACHE_PREFIX, session), async () => {
      const response = await fetch(BILLING_POLICIES_URL, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${ppToken}`,
          'Accept': 'application/json',
        }
      })

      if (!response.ok) {
        const errorText = await response.text()
        throw new Error(`Power Platform API error: ${response.statusText}: ${errorText}`)
      }

      return response.json()
    })

    return NextResponse.json(data)

  } catch (error) {
    console.error('[Billing Policies API] Error:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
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

  try {
    const body = await request.json().catch(() => null)
    const parsed = PowerPlatformBillingPolicyCreateBodySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const ppToken = await getPowerPlatformTokenForUser()

    // A billing policy redirects pay-as-you-go spend to an Azure subscription,
    // so the audit records the target subscription and resource group.
    const auditBase = {
      request,
      session,
      operation: 'powerplatform.billingPolicy.create',
      service: 'power-platform' as const,
      targetType: 'billing_policy',
    }
    const auditDetails: Record<string, unknown> = {
      location: parsed.data.location,
      status: parsed.data.status,
      subscriptionId: parsed.data.billingInstrument.subscriptionId,
      resourceGroup: parsed.data.billingInstrument.resourceGroup,
    }

    const response = await fetch(BILLING_POLICIES_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ppToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(parsed.data),
    })

    const contentType = response.headers.get('content-type') || ''
    const isJson = contentType.includes('application/json')
    const payload = isJson ? await response.json() : await response.text()

    if (!response.ok) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { ...auditDetails, upstreamStatus: response.status },
      })
      // An upstream 401 would make the browser fetch interceptor sign the user
      // out, even though their portal session is valid.
      const status = response.status === 401 ? 403 : response.status
      return NextResponse.json(
        {
          error: `Power Platform API error: ${response.statusText}`,
          details: payload,
        },
        { status }
      )
    }

    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: isJson ? (payload as { id?: string })?.id : undefined,
      details: auditDetails,
    })

    // Best effort: the policy exists upstream, so a failed invalidation must not
    // turn the confirmed create into an error. The list refresh falls back to its TTL.
    await invalidateCacheScope(BILLING_POLICIES_CACHE_PREFIX, session)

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
    console.error('[Billing Policies API] Create error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'powerplatform.billingPolicy.create',
      service: 'power-platform',
      targetType: 'billing_policy',
      error,
    })
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}
