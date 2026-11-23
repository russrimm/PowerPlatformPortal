import { getServerTokens } from '@/lib/getServerToken'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'

/**
 * GET /api/power-platform/licensing/user-per-flow-capacity
 *
 * Retrieves user per flow capacity source data showing which users are consuming
 * per-flow capacity licenses, with filtering and pagination support.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/user-per-flow-capacity-source/get-user-per-flow-capacity-source
 * API Endpoint: https://api.powerplatform.com/licensing/UserPerFlowCapacitySource
 * Required Scope: https://api.powerplatform.com/.default
 * Required Role: Power Platform Administrator or System Administrator
 *
 * Query params (forwarded to upstream API):
 *   startDate                   - (required) ISO 8601 datetime string
 *   endDate                     - (optional) ISO 8601 datetime string, defaults to current UTC
 *   environmentId               - (optional) Filter by environment GUID
 *   userId                      - (optional) Filter by user identifier
 *   flowContext                 - (optional) Filter by flow context
 *   flowLicenseCategorization   - (optional) Filter by license categorization
 *   resourceId                  - (optional) Filter by resource identifier
 *   pageNumber                  - (optional) Page number for pagination
 *   pageSize                    - (optional) Page size for pagination
 */

export const runtime = 'nodejs'
export const maxDuration = 30

export async function GET(request: NextRequest) {
  // Verify authentication FIRST
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(request.url)
  const startDate = searchParams.get('startDate')

  if (!startDate) {
    return NextResponse.json(
      { error: 'startDate is required' },
      { status: 400 }
    )
  }

  try {
    const tenantId = session.user?.tenantId
    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant ID not configured' }, { status: 500 })
    }

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken) {
      return NextResponse.json({ error: 'No access token available' }, { status: 401 })
    }

    let ppToken: string | null = null
    try {
      const { getPowerPlatformDelegatedToken } = await import('@/lib/ppToken')
      ppToken = await getPowerPlatformDelegatedToken({
        userAccessToken: accessToken,
        userIdToken: idToken,
        refreshToken,
      })
    } catch (tokenError) {
      const errorMessage = tokenError instanceof Error ? tokenError.message : 'Unknown error'
      if (errorMessage.includes('AADSTS65001') || errorMessage.includes('has not consented')) {
        return NextResponse.json(
          {
            error: 'Admin consent required for Power Platform API',
            details:
              'The application requires admin consent for the Power Platform API scope (https://api.powerplatform.com/.default). Please have your tenant administrator grant consent via the Azure Portal > App registrations > API permissions.',
            consentRequired: true,
          },
          { status: 403 }
        )
      }
      return NextResponse.json(
        { error: 'Failed to acquire Power Platform API token' },
        { status: 500 }
      )
    }

    if (!ppToken) {
      return NextResponse.json({ error: 'Failed to acquire Power Platform API token' }, { status: 500 })
    }

    // Build upstream query string — only forward non-null params
    const upstream = new URLSearchParams({ 'api-version': '2022-03-01-preview', startDate })
    const optional = ['endDate', 'environmentId', 'userId', 'flowContext', 'flowLicenseCategorization', 'resourceId', 'pageNumber', 'pageSize'] as const
    for (const key of optional) {
      const value = searchParams.get(key)
      if (value) upstream.set(key, value)
    }

    const apiUrl = `https://api.powerplatform.com/licensing/UserPerFlowCapacitySource?${upstream.toString()}`

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 20000)
    let response: Response
    try {
      response = await fetch(apiUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${ppToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeoutId)
    }

    if (response.status === 204) {
      return NextResponse.json({ currentPage: 1, records: [] })
    }

    const result = await response.json().catch(() => ({}))

    if (!response.ok) {
      const msg = result?.error?.message || `Upstream API error (${response.status})`
      return NextResponse.json({ error: msg }, { status: response.status })
    }

    return NextResponse.json(result)
  } catch (error) {
    return toClientError(error, { fallback: 'Internal server error' })
  }
}
