// API route for Power Platform Analytics Recommendations
// GET https://api.powerplatform.com/analytics/advisorRecommendations?api-version=2022-03-01-preview
// Docs: https://learn.microsoft.com/en-us/rest/api/power-platform/analytics/recommendations/get-recommendations
//
// Supports optional query params: environmentId, category, status

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(req.url)
  const environmentId = searchParams.get('environmentId') || ''
  const category = searchParams.get('category') || ''
  const status = searchParams.get('status') || ''

  // Acquire tokens OUTSIDE the cache boundary — getServerTokens() calls headers()
  // which is a dynamic data source forbidden inside unstable_cache.
  let ppToken: string | null = null
  try {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken && !idToken && !refreshToken) {
      return NextResponse.json(
        { notConfigured: true, error: 'Authentication required', details: 'No server-side tokens found.' },
        { status: 401 },
      )
    }
    ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })
  } catch (err) {
    return toClientError(err, {
      fallback: 'Failed to obtain Power Platform token',
      logPrefix: 'power-platform/analytics/recommendations token',
      extra: { notConfigured: true },
      status: 503,
    })
  }

  if (!ppToken) {
    return NextResponse.json(
      { notConfigured: true, error: 'Failed to obtain Power Platform delegated token' },
      { status: 503 },
    )
  }

  // Scope cache per user so different users don't share recommendations.
  const userKey = session.user?.email || 'unknown'
  const cacheKey = scopeCacheKey(`power-platform:analytics:recommendations:${userKey}:${environmentId}:${category}:${status}`, session)

  // Capture the already-resolved token so the closure doesn't call headers() again.
  const resolvedToken = ppToken

  try {
    const recommendations = await cache5min(cacheKey, async () => {
      // Use the documented API endpoint
      const apiUrl = 'https://api.powerplatform.com/analytics/advisorRecommendations?api-version=2022-03-01-preview'

      const apiResp = await fetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${resolvedToken}`,
          Accept: 'application/json',
          'x-ms-client-request-id': crypto.randomUUID(),
          'x-ms-correlation-id': crypto.randomUUID(),
        },
      })

      if (!apiResp.ok) {
        const text = await apiResp.text().catch(() => '')

        if (apiResp.status === 404) {
          return []
        }

        if (apiResp.status === 403 || apiResp.status === 401) {
          throw new Error(
            'Analytics API not enabled: Tenant-Level Analytics must be enabled in the Power Platform Admin Center before recommendations are available.'
          )
        }

        throw new Error(`Recommendations API ${apiResp.status}: ${text.slice(0, 300)}`)
      }

      const result = await apiResp.json()
      let items: Record<string, unknown>[] = Array.isArray(result) ? result : (result?.value ?? [])

      // Log first item to confirm API shape
      if (items.length > 0) {
        logger.debug('[power-platform/analytics/recommendations] First item:', JSON.stringify(items[0]).slice(0, 600))
      }

      // Filter client-side if requested (the API doesn't support these as query params)
      if (environmentId) {
        items = items.filter((r) =>
          String(r.environmentId || r.environment || '').toLowerCase() === environmentId.toLowerCase()
        )
      }
      if (category) {
        items = items.filter((r) =>
          String(r.category || '').toLowerCase() === category.toLowerCase()
        )
      }
      if (status) {
        items = items.filter((r) =>
          String(r.status || '').toLowerCase() === status.toLowerCase()
        )
      }

      return items
    })

    return NextResponse.json({ recommendations })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[power-platform/analytics/recommendations]', err)

    if (
      message.includes('Analytics API not enabled') ||
      message.includes('Tenant-Level Analytics')
    ) {
      return NextResponse.json(
        { notConfigured: true, error: 'Analytics API not enabled' },
        { status: 503 }
      )
    }

    return NextResponse.json(
      { notConfigured: true, error: 'Failed to fetch recommendations' },
      { status: 500 }
    )
  }
}
