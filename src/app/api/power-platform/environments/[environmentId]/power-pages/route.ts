import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { getServerTokens } from '@/lib/getServerToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientErrorResponse } from '@/lib/api-errors'
import { cache10min, scopeCacheKey } from '@/lib/cache'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/environments/[environmentId]/power-pages
 * 
 * Retrieves Power Pages websites for the specified environment
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/powerpages/websites/get-websites
 * 
 * Endpoint: GET https://api.powerplatform.com/powerpages/environments/{environmentId}/websites?api-version=2022-03-01-preview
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

    const result = await cache10min(scopeCacheKey(`power-platform:power-pages:${environmentId}`, session), async () => {
      const apiUrl = `https://api.powerplatform.com/powerpages/environments/${environmentId}/websites?api-version=2022-03-01-preview`
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 15000)
      let response: Response
      try {
        response = await fetch(apiUrl, {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          signal: controller.signal,
        })
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw Object.assign(new Error('Power Pages API timed out'), { status: 504 })
        }
        throw err
      } finally {
        clearTimeout(timeout)
      }
      const responseText = await response.text()
      let data
      try { data = responseText ? JSON.parse(responseText) : {} } catch { data = { rawResponse: responseText } }
      if (!response.ok) {
        const err = Object.assign(
          new Error(`Failed to retrieve Power Pages websites: ${response.status}`),
          { status: response.status }
        )
        throw err
      }
      return { success: true, value: data.value || [], count: data.value?.length || 0 }
    })

    return Response.json(result)

  } catch (error) {
    return toClientErrorResponse(error, {
      fallback: 'Failed to retrieve Power Pages websites',
      logPrefix: 'Get Power Pages',
    })
  }
}
