import 'server-only'

import { invalidateCache, invalidateCacheScopes, scopeCacheKey } from '@/lib/cache'
import { normalizeDataverseUrl } from '@/lib/validators'

type CacheSession = Parameters<typeof scopeCacheKey>[1]

const COMPONENTS_PREFIX = 'pp:solution-components:v3'
const DETAILS_PREFIX = 'pp:solution-details:v1'
const HISTORY_PREFIX = 'pp:solution-history:v1'
const LIST_PREFIX = 'power-platform:dataverse-solutions'

/** Canonical form so `https://org.crm.dynamics.com` and `…/` share one cache entry. */
function canonicalInstance(instanceUrl: string): string {
  return normalizeDataverseUrl(instanceUrl) ?? instanceUrl.trim().replace(/\/$/, '')
}

export function solutionListCacheKey(session: CacheSession, instanceUrl: string): string {
  return scopeCacheKey(`${LIST_PREFIX}:${canonicalInstance(instanceUrl)}`, session)
}

export function solutionComponentsCacheKey(session: CacheSession, instanceUrl: string, solutionId: string): string {
  return scopeCacheKey(COMPONENTS_PREFIX, session, { instanceUrl: canonicalInstance(instanceUrl), solutionId })
}

export function solutionDetailsCacheKey(
  session: CacheSession,
  instanceUrl: string,
  solutionId: string,
  includeDependencies: boolean,
): string {
  return scopeCacheKey(DETAILS_PREFIX, session, {
    instanceUrl: canonicalInstance(instanceUrl),
    solutionId,
    dependencies: includeDependencies,
  })
}

export function solutionHistoryCacheKey(session: CacheSession, instanceUrl: string, solutionId: string): string {
  return scopeCacheKey(HISTORY_PREFIX, session, { instanceUrl: canonicalInstance(instanceUrl), solutionId })
}

/**
 * Serve from the caller-scoped cache, or when `refresh` is set drop the entry and
 * read upstream so a Refresh control shows current data rather than a cached copy.
 */
export async function readSolutionCache<T>(
  key: string,
  options: { refresh: boolean; cache: (key: string, load: () => Promise<T>) => Promise<T> },
  load: () => Promise<T>,
): Promise<T> {
  if (!options.refresh) return options.cache(key, load)
  await invalidateCache(key)
  return load()
}

/**
 * Drop the calling admin's cached solution reads after a confirmed or attempted
 * write, so the next list, detail or history read shows the new state instead of
 * a result cached before the change. Returns false when shared invalidation could
 * not be acknowledged; callers keep the write's own outcome and do not retry it.
 */
export function invalidateSolutionCaches(session: CacheSession, instanceUrl: string): Promise<boolean> {
  return invalidateCacheScopes(
    [`${LIST_PREFIX}:${canonicalInstance(instanceUrl)}`, COMPONENTS_PREFIX, DETAILS_PREFIX, HISTORY_PREFIX],
    session,
  )
}
