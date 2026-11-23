import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { fetchODataJson, ODataHttpError, walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import type { NextRequest } from 'next/server'

/**
 * Power Platform Connectivity - List Connections
 *
 * Retrieves all connections in a specific environment.
 *
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/connectivity/connections/list-connections
 *
 * @route GET /api/power-platform/connections?environmentId={id}
 * @returns {{ value: Connection[] }}
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(request.url)
    const environmentId = searchParams.get('environmentId')

    if (!environmentId) {
      return Response.json({ error: 'environmentId is required' }, { status: 400 })
    }

    // Acquire token outside the cache — headers() cannot be called inside unstable_cache
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })

    if (!ppToken) {
      return Response.json({ error: 'Failed to acquire Power Platform token', requiresAuth: true }, { status: 401 })
    }

    // The connectivity API pages at 100 items — follow nextLink until exhausted.
    const MAX_PAGES = 50
    const initialUrl = `https://api.powerplatform.com/connectivity/environments/${encodeURIComponent(environmentId)}/connections?api-version=2022-03-01-preview`

    let walk: Awaited<ReturnType<typeof walkODataPages<unknown>>>
    try {
      // Continuation links must stay on api.powerplatform.com before the token follows them.
      walk = await walkODataPages<unknown>({
        initialUrl,
        maxPages: MAX_PAGES,
        label: 'power-platform-connections',
        fetchPage: (pageUrl) => fetchODataJson<ODataPage<unknown>>(pageUrl, {
      headers: {
        Authorization: `Bearer ${ppToken}`,
        Accept: 'application/json',
        },
        }),
      })
    } catch (err) {
      if (err instanceof ODataHttpError) {
        console.error('[Connections API] Error response:', err.status, err.body)
        return Response.json({ error: `Power Platform API returned ${err.status}: ${err.body}` }, { status: err.status })
      }
      throw err
    }

    return Response.json({ value: walk.items, count: walk.items.length, truncated: walk.truncated })
  } catch (e) {
    console.error('[Connections API] Unexpected error:', e)
    return toClientError(e, { fallback: "Request failed", status: 500 })
  }
}
