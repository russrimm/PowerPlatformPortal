import "server-only"

import { cache } from "react"
import { verifyAuth } from "@/lib/api-auth"
import { isDelegatedAuthRequiredError } from "@/lib/auth/errors"
import { cache10min, keyForRefresh, scopeCacheKey } from "@/lib/cache"
import { getBapTokenForUser } from "@/lib/graphClient"
import { logger } from "@/lib/logger"

const PP_API_HOST = "api.bap.microsoft.com"
const PP_API_BASE = `https://${PP_API_HOST}`
const PP_API_VERSION = "2021-04-01"
const MAX_PAGES = 20
const REQUEST_TIMEOUT_MS = 30_000

/** Safe, fixed failure categories. Upstream text never reaches the client. */
export type PowerPlatformEnvironmentsFailure =
  | "reauth" // sign-in expired or token could not be acquired
  | "consent" // delegated Power Platform consent is missing
  | "permission" // BAP denied the caller (needs a Power Platform admin role)
  | "throttled"
  | "unavailable"

export type PowerPlatformEnvironmentsResult =
  | {
      ok: true
      environments: unknown[]
      /** True when a later page could not be read; the list may be incomplete. */
      truncated: boolean
    }
  | { ok: false; reason: PowerPlatformEnvironmentsFailure }

class UpstreamStatusError extends Error {
  constructor(readonly status: number) {
    super(`Power Platform environments request failed with HTTP ${status}`)
    this.name = "UpstreamStatusError"
  }
}

interface ListPage {
  value?: unknown[]
  nextLink?: string
}

interface CachedEnvironments {
  environments: unknown[]
  truncated: boolean
}

function isTrustedNextLink(link: string): boolean {
  try {
    const url = new URL(link)
    return url.protocol === "https:" && url.hostname === PP_API_HOST && !url.username && !url.password && !url.port
  } catch {
    return false
  }
}

async function fetchPage(url: string, token: string): Promise<ListPage> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: "no-store",
    redirect: "error",
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    throw new UpstreamStatusError(res.status)
  }
  return (await res.json()) as ListPage
}

async function fetchAllEnvironments(): Promise<CachedEnvironments> {
  const token = await getBapTokenForUser()
  // linkedEnvironmentMetadata carries the Dataverse instance URL; request it explicitly.
  let url: string | undefined =
    `${PP_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments` +
    `?api-version=${PP_API_VERSION}&$expand=properties.linkedEnvironmentMetadata`
  const environments: unknown[] = []
  let truncated = false

  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) {
      truncated = true
      break
    }
    let body: ListPage
    try {
      body = await fetchPage(url, token)
    } catch (err) {
      // The first page failing is a failed load; a later page is a partial result.
      if (page === 0) throw err
      logger.warn("Power Platform environments paging stopped early", { page })
      truncated = true
      break
    }
    if (Array.isArray(body.value)) environments.push(...body.value)
    if (!body.nextLink) break
    if (!isTrustedNextLink(body.nextLink)) {
      logger.warn("Power Platform environments nextLink rejected", { page })
      truncated = true
      break
    }
    url = body.nextLink
  }

  return { environments, truncated }
}

function classifyFailure(err: unknown): PowerPlatformEnvironmentsFailure {
  if (isDelegatedAuthRequiredError(err)) {
    return err.reason === "consent_required" ? "consent" : "reauth"
  }
  if (err instanceof UpstreamStatusError) {
    // An upstream 401/403 means this caller is not entitled; it is never a portal sign-out.
    if (err.status === 401 || err.status === 403) return "permission"
    if (err.status === 429) return "throttled"
  }
  return "unavailable"
}

/**
 * List Power Platform environments **as the signed-in user** (delegated BAP token).
 *
 * Power Platform applies the caller's own admin roles, so the list can never exceed
 * what the operator may see. Cached 10 minutes per caller; `refresh` bypasses the
 * cache. Failures are returned as a fixed, safe category rather than an empty list,
 * so callers can distinguish "no environments" from "could not load".
 */
export const loadPowerPlatformEnvironments = cache(
  async (refresh: boolean = false): Promise<PowerPlatformEnvironmentsResult> => {
    // Authenticate before the cache lookup and any upstream work, so an
    // unauthenticated caller can neither read nor populate an entry.
    const session = await verifyAuth()
    if (!session) return { ok: false, reason: "reauth" }

    try {
      const cacheKey = await keyForRefresh(
        scopeCacheKey("pp:environments:linked", session, { tenant: session.user?.tenantId }),
        refresh,
      )
      const data = await cache10min(cacheKey, fetchAllEnvironments)
      return { ok: true, environments: data.environments, truncated: data.truncated }
    } catch (err) {
      const reason = classifyFailure(err)
      logger.warn("Power Platform environments could not be loaded", {
        reason,
        status: err instanceof UpstreamStatusError ? err.status : undefined,
      })
      return { ok: false, reason }
    }
  }
)

/**
 * Environment list for pages that fall back to their own client fetch on failure.
 * Returns null when the load failed so callers cannot mistake a failure for an
 * empty tenant; prefer {@link loadPowerPlatformEnvironments} to show the reason.
 */
export const getPowerPlatformEnvironments = cache(async (): Promise<unknown[] | null> => {
  const result = await loadPowerPlatformEnvironments(false)
  return result.ok ? result.environments : null
})
