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
import { cache10min, invalidateCacheScope, isRefreshRequest, keyForRefresh, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { PowerPlatformBillingPolicyCreateBodySchema } from '@/lib/schemas/power-platform-writes'
import { getHomeTenantId } from '@/lib/tenants/registry'
import { collectGraphPages, type GraphPage } from '@/lib/graphPagination'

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

const MAX_BILLING_POLICY_PAGES = 5

class BillingPolicyUpstreamError extends Error {
  constructor(readonly upstreamStatus: number) {
    super(`Power Platform billing policy list returned ${upstreamStatus}`)
  }
}

// Only follow continuation links that stay on the Power Platform API origin and
// the billing policy collection, so the delegated token is never forwarded.
function isTrustedBillingPolicyPage(link: string): boolean {
  try {
    const url = new URL(link)
    return url.protocol === 'https:'
      && url.hostname === 'api.powerplatform.com'
      && !url.port
      && !url.username
      && !url.password
      && url.pathname.toLowerCase() === '/licensing/billingpolicies'
  } catch {
    return false
  }
}

interface BillingPolicyList {
  value: unknown[]
  truncated: boolean
}

async function listBillingPolicyPages(ppToken: string): Promise<BillingPolicyList> {
  const { items, complete } = await collectGraphPages<unknown>(async (nextLink) => {
    if (nextLink && !isTrustedBillingPolicyPage(nextLink)) {
      throw new Error('Untrusted billing policy continuation link')
    }
    const response: Response = await fetch(nextLink ?? BILLING_POLICIES_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${ppToken}`, Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'error',
    })
    if (!response.ok) throw new BillingPolicyUpstreamError(response.status)
    const body = (await response.json().catch(() => null)) as GraphPage<unknown> | null
    if (!body || !Array.isArray(body.value)) throw new BillingPolicyUpstreamError(502)
    return body
  }, { maxPages: MAX_BILLING_POLICY_PAGES, label: 'billing-policies' })
  return { value: items, truncated: !complete }
}

// A portal 401 makes the browser fetch interceptor sign the user out, so an
// upstream 401 is reported as a permission problem instead.
function billingPolicyFailure(error: unknown): { status: number; reason: string; fallback: string } | null {
  if (!(error instanceof BillingPolicyUpstreamError)) return null
  switch (error.upstreamStatus) {
    case 401:
    case 403:
      return {
        status: 403,
        reason: 'forbidden',
        fallback: 'Your account cannot list billing plans. A Power Platform administrator role is required.',
      }
    case 404:
      return { status: 404, reason: 'not_found', fallback: 'The billing plan service was not found for this tenant.' }
    case 429:
      return { status: 429, reason: 'throttled', fallback: 'Power Platform is throttling billing plan requests. Try again shortly.' }
    default:
      return { status: 502, reason: 'unavailable', fallback: 'Power Platform could not list billing plans. Try again.' }
  }
}

export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Token must be acquired outside cache (uses cookies internally)
    const ppToken = await getPowerPlatformTokenForUser()

    // Refresh drops the caller's cached list so a newly created plan appears.
    const cacheKey = await keyForRefresh(
      scopeCacheKey(BILLING_POLICIES_CACHE_PREFIX, session),
      isRefreshRequest(request),
    )
    const data = await cache10min(cacheKey, () => listBillingPolicyPages(ppToken))

    // The portal signs into one home tenant, which is the tenant queried.
    const tenantId = getHomeTenantId()
    return NextResponse.json({
      value: data.value,
      truncated: data.truncated,
      ...(tenantId ? { tenantIdPrefix: tenantId.slice(0, 8) } : {}),
    })

  } catch (error) {
    const failure = billingPolicyFailure(error)
    if (failure) {
      return toClientError(error, {
        fallback: failure.fallback,
        status: failure.status,
        extra: { reason: failure.reason },
        logPrefix: 'Billing Policies API',
      })
    }
    return toClientError(error, { fallback: "Internal server error", status: 500, logPrefix: 'Billing Policies API' })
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
      cache: 'no-store',
      redirect: 'error',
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
      // The upstream body can carry request and tenant identifiers, so only its status is logged.
      logger.warn('[Billing Policies API] Upstream rejected the billing plan request', { status: response.status })
      // An upstream 401 would make the browser fetch interceptor sign the user
      // out, even though their portal session is valid.
      const status = response.status === 401 ? 403 : response.status
      return NextResponse.json(
        {
          error: `Power Platform API error: ${response.status}`,
          message: 'The billing plan was not created. Check the name, region, subscription and resource group, and that you can use that subscription, then try again.',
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
