import { getDelegatedGraphToken } from '@/lib/delegatedGraph'
import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache1hour, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { requireAccountTenantId } from '@/lib/accountTenant'

export const dynamic = 'force-dynamic'

/**
 * GET /api/graph/tenant-info
 * 
 * Fetches tenant information using Microsoft Graph API
 * Endpoint: GET /tenantRelationships/findTenantInformationByTenantId(tenantId='{id}')
 * 
 * Uses app-only authentication (client credentials) to avoid token expiration issues
 * Returns: { tenantId, displayName, defaultDomainName, federationBrandName }
 */
export async function GET() {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const data = await cache1hour(scopeCacheKey('graph:tenant-info', session), async () => {
      const accessToken = await getDelegatedGraphToken()
      if (!accessToken) throw new Error('Failed to obtain access token')

      const tenantId = await requireAccountTenantId()
      if (!tenantId) throw new Error('Tenant ID not configured')

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 5000)

      try {
        const response = await fetch(
          `https://graph.microsoft.com/v1.0/tenantRelationships/findTenantInformationByTenantId(tenantId='${tenantId}')`,
          {
            method: 'GET',
            headers: {
              'Authorization': `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            signal: controller.signal
          }
        )
        clearTimeout(timeoutId)

        if (!response.ok) {
          const errorText = await response.text()
          throw new Error(`Graph API error ${response.status}: ${errorText}`)
        }

        const d = await response.json()
        return {
          tenantId: d.tenantId,
          displayName: d.displayName,
          defaultDomainName: d.defaultDomainName,
          federationBrandName: d.federationBrandName
        }
      } catch (err) {
        clearTimeout(timeoutId)
        throw err
      }
    })

    return NextResponse.json(data)

  } catch (error) {
    console.error('[tenant-info] Error:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}
