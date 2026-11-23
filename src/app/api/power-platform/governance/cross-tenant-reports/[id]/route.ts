/**
 * Power Platform Cross-Tenant Connection Report Details API
 * 
 * GET /api/power-platform/governance/cross-tenant-reports/[id] - Get a specific report
 * 
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/governance/cross-tenant-connection-reports
 */

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { GUID_RE } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

const PP_API_BASE = 'https://api.powerplatform.com'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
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

    const { id } = await params
    if (!id || !GUID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid id (must be a GUID)' }, { status: 400 })
    }

    const data = await cache10min(scopeCacheKey(`power-platform:cross-tenant-report:${id}`, session), async () => {
      const response = await fetch(
        `${PP_API_BASE}/governance/crossTenantConnectionReports/${id}?api-version=2022-03-01-preview`,
        { headers: { 'Authorization': `Bearer ${ppToken}`, 'Accept': 'application/json' } }
      )
      if (!response.ok) {
        const errorText = await response.text()
        throw new Error(`Power Platform API error: ${response.status} - ${errorText.substring(0, 200)}`)
      }
      return await response.json()
    })
    return NextResponse.json(data)

  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to get cross-tenant connection report',
      logPrefix: '[Cross-Tenant Report] Get error',
    })
  }
}
