/**
 * Power Platform Cross-Tenant Connection Reports API
 * 
 * GET /api/power-platform/governance/cross-tenant-reports - List all reports
 * POST /api/power-platform/governance/cross-tenant-reports - Create a new report
 * 
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/governance/cross-tenant-connection-reports
 */

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { ForwardablePowerPlatformBodySchema } from '@/lib/schemas/power-platform-writes'

const PP_API_BASE = 'https://api.powerplatform.com'
const CROSS_TENANT_REPORTS_TIMEOUT_MS = 12000

const isNetworkFetchFailure = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const message = error.message.toLowerCase()
  return (
    error.name === 'AbortError' ||
    message.includes('fetch failed') ||
    message.includes('econnreset') ||
    message.includes('enotfound') ||
    message.includes('etimedout')
  )
}

export async function GET() {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Get Power Platform delegated token
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken
    })

    if (!ppToken) {
      return NextResponse.json(
        { error: 'Failed to obtain Power Platform access token' },
        { status: 500 }
      )
    }

    // List all cross-tenant connection reports
    const requestController = new AbortController()
    const timeoutId = setTimeout(() => requestController.abort(), CROSS_TENANT_REPORTS_TIMEOUT_MS)
    let response: Response

    try {
      response = await fetch(
        `${PP_API_BASE}/governance/crossTenantConnectionReports?api-version=2022-03-01-preview`,
        {
          headers: {
            'Authorization': `Bearer ${ppToken}`,
            'Accept': 'application/json'
          },
          signal: requestController.signal,
        }
      )
    } catch (networkError) {
      if (isNetworkFetchFailure(networkError)) {
        const networkMessage = networkError instanceof Error ? networkError.message : 'fetch failed'
        console.warn('[Cross-Tenant Reports] Upstream API unreachable, returning empty list:', networkMessage)
        return NextResponse.json({ value: [], sourceUnavailable: true, details: 'Network error' }, { status: 200 })
      }
      throw networkError
    } finally {
      clearTimeout(timeoutId)
    }

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[Cross-Tenant Reports] List error:', {
        status: response.status,
        statusText: response.statusText,
        error: errorText
      })

      return NextResponse.json(
        { 
          error: `Power Platform API error: ${response.status}`,
          details: errorText,
          status: response.status
        },
        { status: response.status }
      )
    }

    const data = await response.json()
    
    // Debug: Log the response structure
    logger.debug('[Cross-Tenant Reports] List response:', {
      totalReports: data.value?.length || 0,
      hasNextLink: !!data['@odata.nextLink'],
      reportStatuses: data.value?.map((r: { reportId: string; status: string }) => ({ id: r.reportId, status: r.status })) || []
    })
    
    return NextResponse.json(data)

  } catch (error) {
    if (isNetworkFetchFailure(error)) {
      const networkMessage = error instanceof Error ? error.message : 'fetch failed'
      console.warn('[Cross-Tenant Reports] Network failure, returning empty list:', networkMessage)
      return NextResponse.json({ value: [], sourceUnavailable: true, details: 'Network error' }, { status: 200 })
    }

    return toClientError(error, {
      fallback: 'Failed to list cross-tenant connection reports',
      logPrefix: '[Cross-Tenant Reports] List error',
    })
  }
}

export async function POST(request: Request) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const auditBase = {
    request,
    session,
    operation: 'power-platform.cross-tenant-report.create',
    service: 'power-platform' as const,
    targetType: 'crossTenantConnectionReport',
  }

  try {
    const parsedBody = ForwardablePowerPlatformBodySchema.safeParse(await request.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const body = parsedBody.data

    // Get Power Platform delegated token
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken
    })

    if (!ppToken) {
      return NextResponse.json(
        { error: 'Failed to obtain Power Platform access token' },
        { status: 500 }
      )
    }

    // Create a new cross-tenant connection report
    const response = await fetch(
      `${PP_API_BASE}/governance/crossTenantConnectionReports?api-version=2022-03-01-preview`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${ppToken}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify(body)
      }
    )

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[Cross-Tenant Reports] Create error:', {
        status: response.status,
        statusText: response.statusText,
        error: errorText
      })

      // This branch returns rather than throws, so the catch below never sees it.
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { upstreamStatus: response.status },
      })

      return NextResponse.json(
        { 
          error: `Power Platform API error: ${response.status}`,
          details: errorText,
          status: response.status
        },
        { status: response.status }
      )
    }

    const data = await response.json()

    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: typeof data?.reportId === 'string' ? data.reportId : undefined,
      details: { upstreamStatus: response.status },
    })

    return NextResponse.json(data)

  } catch (error) {
    await logSensitiveActionFailure({
      ...auditBase,
      error: error instanceof Error ? error : new Error(String(error)),
    })
    return toClientError(error, {
      fallback: 'Failed to create cross-tenant connection report',
      logPrefix: '[Cross-Tenant Reports] Create error',
    })
  }
}
