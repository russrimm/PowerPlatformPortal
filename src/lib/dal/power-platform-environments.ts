import "server-only"

import { cache } from "react"
import { verifyAuth } from "@/lib/api-auth"
import { cache10min, scopeCacheKey } from "@/lib/cache"
import { getBapTokenForUser } from "@/lib/graphClient"

const PP_API_BASE = "https://api.bap.microsoft.com"
const PP_API_VERSION = "2021-04-01"

async function getPowerPlatformBapToken(): Promise<string> {
  return getBapTokenForUser()
}

/**
 * Fetch the lightweight summary list of Power Platform environments.
 * Cached 10 minutes server-side, per caller. Returns null on error to allow graceful client fallback.
 */
export const getPowerPlatformEnvironments = cache(async (): Promise<unknown[] | null> => {
  try {
    // Authenticate before the cache lookup and any app-only upstream work, so an
    // unauthenticated caller can neither read nor populate an entry.
    const session = await verifyAuth()
    if (!session) return null

    const cacheKey = scopeCacheKey("pp:environments:summary", session, {
      tenant: session.user?.tenantId,
    })
    const data = await cache10min(cacheKey, async () => {
      const token = await getPowerPlatformBapToken()
      const res = await fetch(
        `${PP_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${PP_API_VERSION}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      )
      if (!res.ok) {
        const text = await res.text()
        throw new Error(`PP environments fetch failed: ${text}`)
      }
      return res.json()
    })
    return (data as { value?: unknown[] }).value ?? []
  } catch {
    return null
  }
})
