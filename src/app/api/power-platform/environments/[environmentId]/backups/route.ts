import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { getServerTokens } from '@/lib/getServerToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/environments/[environmentId]/backups
 * 
 * Retrieves all backups for the specified environment
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-backup/get-environment-backups
 * 
 * Endpoint: GET https://api.powerplatform.com/environmentmanagement/environments/{environmentId}/backups?api-version=2022-03-01-preview
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ environmentId: string }> | { environmentId: string } }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const resolvedParams = await params
    const environmentId = resolvedParams?.environmentId
    if (!environmentId) {
      return Response.json({ error: 'environmentId is required' }, { status: 400 })
    }
    if (!/^[0-9a-fA-F-]{36}$/.test(environmentId)) {
      return Response.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
    }

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })

    if (!token) {
      return Response.json({ error: 'Failed to obtain Power Platform token' }, { status: 500 })
    }

    const data = await cache10min(scopeCacheKey(`power-platform:environment-backups:${environmentId}`, session), async () => {
      const apiUrl = `https://api.powerplatform.com/environmentmanagement/environments/${environmentId}/backups?api-version=2022-03-01-preview`
      const response = await fetch(apiUrl, {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      })
      const responseText = await response.text()
      let result
      try { result = responseText ? JSON.parse(responseText) : {} } catch { result = { rawResponse: responseText } }
      if (!response.ok) throw new Error(`Failed to retrieve environment backups: ${response.status}`)
      return { success: true, backups: result.collection || [], count: result.collection?.length || 0, continuationToken: result.continuationToken || null }
    })

    return Response.json(data)

  } catch (error) {
    console.error('[Get Environment Backups] Error:', error)
    return toClientError(error, { fallback: 'Internal server error' })
  }
}
