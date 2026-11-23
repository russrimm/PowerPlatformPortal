import 'server-only'

import { invalidateCache, invalidateCacheScopes, type scopeCacheKey } from '@/lib/cache'

type Session = Parameters<typeof scopeCacheKey>[1]

/**
 * Cache prefixes for the Azure list reads. Read and write routes build their
 * keys here so a write drops exactly the entries its list read serves. Entries
 * are caller-scoped by `scopeCacheKey`, so an invalidation only affects the
 * calling admin's entries.
 */
export const azureCachePrefix = {
  subscriptions: 'azure:subscriptions',
  sqlDatabases: 'azure:sql-databases',
  redisCaches: 'azure:redis-caches',
  hostPools: 'azure:avd-host-pools',
  virtualMachines: 'azure:vms',
  reservationRecommendations: 'azure:reservation-recommendations',
  reservationDetails: 'azure:reservation-details',
  reservationSummaries: 'azure:reservation-summaries',
} as const

/** `?refresh=true` is the only accepted spelling, matching the DevOps routes. */
export function isRefreshRequest(searchParams: URLSearchParams): boolean {
  return searchParams.get('refresh') === 'true'
}

/**
 * When the request carries `refresh=true`, drop the caller's cached entry so the
 * read that follows goes to the provider and repopulates the cache. A Refresh
 * control then shows current data instead of a copy cached before the change.
 */
export async function bypassAzureCacheWhenRefreshing(key: string, searchParams: URLSearchParams): Promise<void> {
  if (isRefreshRequest(searchParams)) await invalidateCache(key)
}

/**
 * Drop the calling admin's cached reads after a confirmed provider write. A
 * failed invalidation never changes the write's outcome: the provider mutation
 * already succeeded and must not be retried, so this returns false instead of
 * throwing.
 */
export async function invalidateAzureCaches(session: Session, prefixes: readonly string[]): Promise<boolean> {
  try {
    return await invalidateCacheScopes(prefixes, session)
  } catch {
    return false
  }
}
