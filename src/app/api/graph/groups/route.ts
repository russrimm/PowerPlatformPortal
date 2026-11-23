import { getDelegatedGraphClient, DelegatedAuthError } from '@/lib/delegatedGraph'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache5min, generateCacheKey, scopeCacheKey } from '@/lib/cache'
import { ODATA_SELECT_RE } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

const DEFAULT_SELECT = 'id,displayName,groupTypes,securityEnabled,mailEnabled'

/**
 * GET /api/graph/groups
 * List / search groups using app-only permissions (Group.Read.All).
 * App-only is sufficient for admin dashboard use cases and avoids OBO token
 * failures that occur when delegated tokens are expired or unavailable.
 */
export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Parse query parameters
    const { searchParams } = new URL(request.url)
    const search = searchParams.get('search') || ''
    const selectRaw = searchParams.get('$select') || DEFAULT_SELECT
    const top = Math.min(parseInt(searchParams.get('$top') || '100', 10), 999)

    // SECURITY: $select was previously concatenated raw, allowing OData injection.
    const select = ODATA_SELECT_RE.test(selectRaw) ? selectRaw : DEFAULT_SELECT
    if (search.length > 128) {
      return NextResponse.json({ error: 'Invalid search (max 128 chars)' }, { status: 400 })
    }

    const cacheKey = scopeCacheKey(generateCacheKey('graph:groups', { search: search || null, select, top }), session)
    const data = await cache5min(cacheKey, async () => {
      const client = await getDelegatedGraphClient()

      // Build OData query — escape single quotes for safe filter injection
      const safSearch = search.replace(/'/g, "''")
      let apiPath = `/groups?$select=${select}&$top=${top}`
      if (search.length >= 3) {
        apiPath += `&$filter=startswith(displayName,'${safSearch}')`
      }

      return client.api(apiPath).get()
    })

    return NextResponse.json(data)

  } catch (error) {
    console.error('[Graph/groups] Error:', error)

    // The Graph SDK attaches statusCode to errors — propagate it so the SWR
    // client can suppress auth/permission errors without logging noise.
    const sdkError = error as { statusCode?: number; code?: string; message?: string }
    if (sdkError.statusCode && sdkError.statusCode >= 400) {
      const status = sdkError.statusCode === 401 ? 403 : sdkError.statusCode
      return toClientError(sdkError, { fallback: "Request failed" })
    }

    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
