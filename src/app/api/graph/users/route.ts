import { getGraphDelegatedToken } from '@/lib/graphClient'
import { getServerTokens } from '@/lib/getServerToken'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { logger } from '@/lib/logger'

function escapeODataString(value: string) {
  return value.replace(/'/g, "''")
}

/**
 * GET /api/graph/users
 * Fetch or search for users
 */
export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Get Graph delegated token
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getGraphDelegatedToken({
      userAccessToken: accessToken ?? undefined,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
    })

    // Parse query parameters
    const { searchParams } = new URL(request.url)
    const search = searchParams.get('search') || ''
    const select = searchParams.get('$select') || 'id,displayName,userPrincipalName,mail,userType'
    const parsedTop = parseInt(searchParams.get('$top') || '100', 10)
    const top = Number.isFinite(parsedTop) ? Math.min(Math.max(parsedTop, 1), 999) : 100

    // Build URL based on whether search is provided
    const url = new URL('https://graph.microsoft.com/v1.0/users')
    url.searchParams.set('$select', select)
    url.searchParams.set('$top', String(top))

    if (search && search.length >= 3) {
      const escapedSearch = escapeODataString(search)
      // Search mode: filter by display name or UPN
      url.searchParams.set('$filter', `startswith(displayName,'${escapedSearch}') or startswith(userPrincipalName,'${escapedSearch}')`)
    }

    // Add additional fields for tenant reporting if requested
    if ((!search || search.length < 3) && select.includes('accountEnabled')) {
      url.searchParams.set('$expand', 'manager($select=displayName)')
    }

    const response = await fetch(url.toString(), {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'ConsistencyLevel': 'eventual'
      }
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[Graph] Error fetching users:', response.status, errorText)
      return NextResponse.json({ error: 'Failed to fetch users' }, { status: response.status })
    }

    const data = await response.json()
    
    logger.debug('[Graph Users] Fetched', data.value?.length || 0, 'users')
    
    return NextResponse.json(data)

  } catch (error) {
    console.error('[Graph] Error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
