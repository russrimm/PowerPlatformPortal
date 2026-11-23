import { getServerTokens } from '@/lib/getServerToken'
import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'

/**
 * GET /api/power-platform/licensing/tenant-capacity
 * 
 * Retrieves tenant capacity details including database, file, and log capacity.
 * Uses the Power Platform API with delegated permissions.
 * 
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/tenant-capacity-details/get-tenant-capacity-details
 * API Endpoint: https://api.powerplatform.com/licensing/tenantCapacity
 * Required Scope: https://api.powerplatform.com/.default
 * Required Role: Power Platform Administrator or System Administrator
 */

// Configure runtime
export const runtime = 'nodejs'
export const maxDuration = 30 // Maximum duration in seconds

const TENANT_CAPACITY_TIMEOUT_MS = 12000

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

const emptyTenantCapacityResponse = {
  total: { database: 0, file: 0, log: 0 },
  used: { database: 0, file: 0, log: 0 },
  capacityType: {
    databaseCapacity: { allocated: 0, consumed: 0 },
    fileCapacity: { allocated: 0, consumed: 0 },
    logCapacity: { allocated: 0, consumed: 0 },
  },
  sourceUnavailable: true,
}

export async function GET() {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const startTime = Date.now()
  
  try {
    // Verify environment variables are set
    if (!session.user?.tenantId) {
      console.error('[Tenant Capacity] Missing Azure environment variables:', {
        hasClientId: !!process.env.AZURE_CLIENT_ID,
        hasClientSecret: !!process.env.AZURE_CLIENT_SECRET,
        hasTenantId: !!process.env.AZURE_TENANT_ID,
        nodeEnv: process.env.NODE_ENV,
        azureSiteName: process.env.WEBSITE_SITE_NAME,
        elapsed: Date.now() - startTime
      })
      return NextResponse.json({
        error: 'Server configuration error',
        details: 'Required Azure credentials not configured on server'
      }, { status: 500 })
    }

    // Get tenant ID from environment
    const tenantId = session.user?.tenantId
    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant ID not configured' }, { status: 500 })
    }

    // Get server tokens
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken) {
      return NextResponse.json({ error: 'No access token available' }, { status: 401 })
    }

    // Get Power Platform API delegated token (not licensing-specific)
    let ppToken: string | null = null
    
    try {
      const { getPowerPlatformDelegatedToken } = await import('@/lib/ppToken')
      ppToken = await getPowerPlatformDelegatedToken({
        userAccessToken: accessToken,
        userIdToken: idToken,
        refreshToken: refreshToken
      })
    } catch (tokenError) {
      const errorMessage = tokenError instanceof Error ? tokenError.message : 'Unknown error'
      console.error('[Tenant Capacity] Token acquisition failed after', Date.now() - startTime, 'ms:', errorMessage)
      
      // Check for consent errors (AADSTS65001)
      if (errorMessage.includes('AADSTS65001') || errorMessage.includes('has not consented')) {
        return NextResponse.json({ 
          error: 'Admin consent required for Power Platform API',
          details: 'The application requires admin consent for the Power Platform API scope (https://api.powerplatform.com/.default). Please have your tenant administrator grant consent via the Azure Portal > App registrations > API permissions.',
          consentRequired: true
        }, { status: 403 })
      }
      
      return NextResponse.json({ 
        error: 'Failed to acquire Power Platform API token'
      }, { status: 500 })
    }

    if (!ppToken) {
      return NextResponse.json({ 
        error: 'Failed to acquire Power Platform API token' 
      }, { status: 500 })
    }

    // Call the Power Platform API for tenant capacity details (cached 10 min)
    const data = await cache10min(scopeCacheKey('power-platform:tenant-capacity', session), async () => {
      const apiUrl = `https://api.powerplatform.com/licensing/tenantCapacity?api-version=2022-03-01-preview`
      const requestController = new AbortController()
      const timeoutId = setTimeout(() => requestController.abort(), TENANT_CAPACITY_TIMEOUT_MS)
      let response: Response
      try {
        response = await fetch(apiUrl, {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${ppToken}`,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          signal: requestController.signal,
        })
      } finally {
        clearTimeout(timeoutId)
      }
      const result = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(result.error?.message || `Failed to fetch tenant capacity details (${response.status})`)
      }
      return result
    })

    // Success - return capacity data
    return NextResponse.json(data)

  } catch (error) {
    if (isNetworkFetchFailure(error)) {
      const networkMessage = error instanceof Error ? error.message : 'fetch failed'
      console.warn('[Tenant Capacity] Network failure after', Date.now() - startTime, 'ms, returning empty response:', networkMessage)
      return NextResponse.json(
        {
          ...emptyTenantCapacityResponse,
          details: 'Network error',
        },
        { status: 200 }
      )
    }

    console.error('[Tenant Capacity] Unexpected error after', Date.now() - startTime, 'ms:', error)
    return NextResponse.json({
      error: 'Internal server error while fetching tenant capacity details',
      elapsed: Date.now() - startTime
    }, { status: 500 })
  }
}
