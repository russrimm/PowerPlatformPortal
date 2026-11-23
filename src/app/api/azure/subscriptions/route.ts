import { getAzureTokenForUser } from '@/lib/graphClient'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { NextResponse, type NextRequest } from 'next/server'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { collectArmPages, ARM_ORIGIN } from '@/lib/azure/armCollection'
import { azureCachePrefix, bypassAzureCacheWhenRefreshing } from '@/lib/azureCache.server'

const SUBSCRIPTIONS_MAX_PAGES = 20

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const cacheKey = scopeCacheKey(azureCachePrefix.subscriptions, session)
    await bypassAzureCacheWhenRefreshing(cacheKey, request.nextUrl.searchParams)

    const result = await cache10min(cacheKey, async () => {
      const accessToken = await getAzureTokenForUser()
      const subscriptions = await collectArmPages<unknown>(
        `${ARM_ORIGIN}/subscriptions?api-version=2020-01-01`,
        accessToken,
        { maxPages: SUBSCRIPTIONS_MAX_PAGES, operation: 'list subscriptions' },
      )
      return { value: subscriptions.items, count: subscriptions.items.length, complete: subscriptions.complete }
    })
    return NextResponse.json(result)
  } catch (error) {
    return toClientError(error, { fallback: 'Failed to fetch subscriptions', logPrefix: 'Azure Subscriptions' })
  }
}
