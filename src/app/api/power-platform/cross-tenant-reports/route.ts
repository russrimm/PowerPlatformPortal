import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { getServerTokens } from '@/lib/getServerToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { cache10min } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/power-platform/cross-tenant-reports
 * 
 * Lists all cross-tenant connection reports for a tenant
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/governance/cross-tenant-connection-reports/list-cross-tenant-connection-reports
 * 
 * Endpoint: GET https://api.powerplatform.com/governance/crossTenantConnectionReports?api-version=2022-03-01-preview
 */
export async function GET() {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken ?? undefined,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined
    })

    if (!token) {
      return Response.json(
        { error: 'Failed to acquire Power Platform API token' },
        { status: 500 }
      )
    }

    // Fetch cross-tenant connection reports from Power Platform API
    const apiUrl = 'https://api.powerplatform.com/governance/crossTenantConnectionReports?api-version=2022-03-01-preview'
    
    const response = await fetch(apiUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[Cross Tenant Reports API] Error:', response.status, errorText)
      
      return Response.json(
        {
          error: `Power Platform API error: ${response.status} ${response.statusText}`,
          details: errorText,
          status: response.status,
        },
        { status: response.status }
      )
    }

    const data = await response.json()
    
    // Log summary for debugging
    logger.debug(`[Cross Tenant Reports API] Retrieved ${data.value?.length || 0} reports`)
    
    return Response.json(data)
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to fetch cross-tenant connection reports',
      status: 500,
    })
  }
}

/**
 * POST /api/power-platform/cross-tenant-reports
 * 
 * Creates a new cross-tenant connection report
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/governance/cross-tenant-connection-reports/create-cross-tenant-connection-report
 * 
 * Endpoint: POST https://api.powerplatform.com/governance/crossTenantConnectionReports?api-version=2022-03-01-preview
 */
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
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken ?? undefined,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined
    })

    if (!token) {
      return Response.json(
        { error: 'Failed to acquire Power Platform API token' },
        { status: 500 }
      )
    }

    // Create cross-tenant connection report via Power Platform API
    const apiUrl = 'https://api.powerplatform.com/governance/crossTenantConnectionReports?api-version=2022-03-01-preview'
    
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    })

    // 202 is the normal path here: the report is generated asynchronously. Audit
    // the failure explicitly because this branch returns rather than throws, so
    // a bare try/catch would record an upstream rejection as a success.
    if (!response.ok && response.status !== 202) {
      const errorText = await response.text()
      console.error('[Cross Tenant Reports API] Create Error:', response.status, errorText)

      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { upstreamStatus: response.status },
      })

      return Response.json(
        {
          error: `Power Platform API error: ${response.status} ${response.statusText}`,
          details: errorText,
          status: response.status,
        },
        { status: response.status }
      )
    }

    const data = await response.json()

    // Log report creation
    logger.debug(`[Cross Tenant Reports API] Report created/initiated: ${data.reportId || 'unknown'}`)

    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: typeof data.reportId === 'string' ? data.reportId : undefined,
      details: { upstreamStatus: response.status },
    })

    return Response.json(data, { status: response.status })
  } catch (error) {
    await logSensitiveActionFailure({
      ...auditBase,
      error: error instanceof Error ? error : new Error(String(error)),
    })
    return toClientError(error, {
      fallback: 'Failed to create cross-tenant connection report',
      status: 500,
    })
  }
}
