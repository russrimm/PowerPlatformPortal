import type { NextRequest } from 'next/server'
/**
 * GET /api/graph/users/by-id?id=<objectId>
 * 
 * Retrieves user display name by object ID from Microsoft Graph
 */

import { getDelegatedGraphToken } from '@/lib/delegatedGraph'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return Response.json({ error: 'id parameter is required', success: false }, { status: 400 })
    }

    const user = await cache10min(scopeCacheKey(`graph:user:by-id:${encodeURIComponent(id)}`, session), async () => {
      const accessToken = await getDelegatedGraphToken()

      // Call Microsoft Graph API to get user by ID
      const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(id)}?$select=id,displayName,userPrincipalName,mail`
      
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        }
      })

      if (!response.ok) {
        const errorText = await response.text()
        throw Object.assign(new Error(`Failed to fetch user (${response.status})`), { statusCode: response.status, details: errorText })
      }

      return response.json()
    })

    return Response.json({ success: true, user })
    
  } catch (error) {
    return toClientError(error, { fallback: "Request failed", extra: { success: false } })
  }
}
