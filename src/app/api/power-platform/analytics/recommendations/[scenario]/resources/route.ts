// GET /api/power-platform/analytics/recommendations/[scenario]/resources
// Docs: https://learn.microsoft.com/en-us/rest/api/power-platform/analytics/recommendations/get-recommendation-resources

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { SAFE_SLUG_RE } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ scenario: string }> },
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { scenario } = await params
  if (!scenario || !SAFE_SLUG_RE.test(scenario)) {
    return NextResponse.json({ error: 'Invalid scenario' }, { status: 400 })
  }

  // Acquire tokens outside the cache boundary (headers() forbidden inside unstable_cache)
  let ppToken: string | null = null
  try {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken && !idToken && !refreshToken) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    ppToken = await getPowerPlatformDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[pp/recommendations/resources] Token error:', message)
    return NextResponse.json({ error: 'Failed to obtain Power Platform token' }, { status: 503 })
  }

  if (!ppToken) {
    return NextResponse.json({ error: 'Failed to obtain delegated token' }, { status: 503 })
  }

  const userKey = session.user?.email || 'unknown'
  const cacheKey = scopeCacheKey(`power-platform:analytics:recommendation-resources:${userKey}:${scenario}`, session)
  const resolvedToken = ppToken

  try {
    const resources = await cache5min(cacheKey, async () => {
      const encodedScenario = encodeURIComponent(scenario)
      const url = `https://api.powerplatform.com/analytics/advisorRecommendations/${encodedScenario}/resources?api-version=2022-03-01-preview`

      const resp = await fetch(url, {
        headers: {
          Authorization: `Bearer ${resolvedToken}`,
          Accept: 'application/json',
          'x-ms-client-request-id': crypto.randomUUID(),
        },
      })

      if (!resp.ok) {
        const text = await resp.text().catch(() => '')
        // Some recommendation types don't support resources — return empty instead of erroring
        if (resp.status === 400) {
          let parsed: { error?: { code?: string } } = {}
          try { parsed = JSON.parse(text) } catch { /* ignore */ }
          if (parsed?.error?.code === 'UnsupportedRecommendationResourceType') {
            return []
          }
        }
        throw new Error(`Resources API ${resp.status}: ${text.slice(0, 300)}`)
      }

      const data = await resp.json()
      const items = Array.isArray(data) ? data : (data?.value ?? [])
      return items
    })

    return NextResponse.json({ resources })
  } catch (err) {
    return toClientError(err, { fallback: "Unknown error" })
  }
}
