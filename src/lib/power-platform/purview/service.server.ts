import 'server-only'

import type { Session } from 'next-auth'

import { keyForRefresh, readCachedValue, scopeCacheKey, writeCachedValue } from '@/lib/cache'

import { discoverAccounts } from './accounts.server'
import { acquirePurviewToken } from './client.server'
import { runLineage, runSearch, type SearchInput } from './explore.server'
import { getSection } from './registry'
import { runSection, type LoaderContext } from './sections.server'
import {
  PURVIEW_TENANT_HOST,
  type AccountsPayload,
  type LineageDirection,
  type LineagePayload,
  type PurviewSectionId,
  type SearchFilters,
  type SearchPayload,
  type SectionPayload,
} from './types'
import { TENANT_TARGET, type AccountTarget } from './validation'

const CACHE_TTL_SECONDS = 300
const SECTION_PREFIX = 'power-platform:purview:section'
const ACCOUNTS_PREFIX = 'power-platform:purview:accounts'

/** Sections that label rows with a governance domain name. */
const NEEDS_DOMAIN_NAMES: ReadonlySet<PurviewSectionId> = new Set(['dataProducts', 'terms', 'cdes', 'okrs'])

/**
 * Caches a payload per signed-in user for five minutes. A transient outage is
 * never cached, so a refresh or the next load retries it; access and
 * provisioning answers are cached because they only change when a role does,
 * and the Refresh button bypasses the cache.
 */
async function cachedPayload<T>(
  session: Session | null,
  prefix: string,
  params: Record<string, string>,
  refresh: boolean,
  compute: () => Promise<T>,
  isTransient: (value: T) => boolean,
): Promise<T> {
  const key = await keyForRefresh(scopeCacheKey(prefix, session, params), refresh)
  const hit = await readCachedValue<T>(key)
  if (hit) return hit
  const fresh = await compute()
  if (!isTransient(fresh)) await writeCachedValue(key, fresh, CACHE_TTL_SECONDS)
  return fresh
}

export async function loadAccounts(session: Session | null, refresh = false): Promise<AccountsPayload> {
  return cachedPayload(session, ACCOUNTS_PREFIX, {}, refresh, discoverAccounts, (payload) => payload.discovery.status === 'unavailable')
}

async function domainNames(session: Session | null, token: string): Promise<Map<string, string>> {
  const domains = await loadSectionWithToken(session, TENANT_TARGET, 'domains', token, false)
  return new Map(
    domains.status === 'available'
      ? domains.rows.flatMap((row) => (typeof row.name === 'string' ? [[row.id, row.name] as [string, string]] : []))
      : [],
  )
}

async function loadSectionWithToken(
  session: Session | null,
  target: AccountTarget,
  id: PurviewSectionId,
  token: string,
  refresh: boolean,
): Promise<SectionPayload> {
  const def = getSection(id)
  const tenantScoped = def.scope === 'tenant'
  const host = tenantScoped ? PURVIEW_TENANT_HOST : target.host
  return cachedPayload(
    session,
    SECTION_PREFIX,
    { account: tenantScoped ? 'tenant' : target.key, section: id },
    refresh,
    async () => {
      const ctx: LoaderContext = {
        token,
        def,
        host,
        domainNames: NEEDS_DOMAIN_NAMES.has(id) ? await domainNames(session, token) : new Map(),
      }
      return runSection(ctx)
    },
    (payload) => payload.status === 'unavailable',
  )
}

/**
 * Loads one section for the signed-in user. A missing delegated grant throws
 * (the route reports it as consent required); every other failure comes back
 * as a status on the payload.
 */
export async function loadSection(
  session: Session | null,
  target: AccountTarget,
  id: PurviewSectionId,
  refresh = false,
): Promise<SectionPayload> {
  const token = await acquirePurviewToken()
  return loadSectionWithToken(session, target, id, token, refresh)
}

export async function searchAssets(
  target: AccountTarget,
  input: { keywords: string; filters: SearchFilters; limit: number; offset: number },
): Promise<SearchPayload> {
  const token = await acquirePurviewToken()
  const request: SearchInput = { host: target.host, ...input }
  return runSearch(token, request)
}

export async function loadLineage(
  target: AccountTarget,
  guid: string,
  direction: LineageDirection,
  depth: number,
): Promise<LineagePayload> {
  const token = await acquirePurviewToken()
  return runLineage(token, target.host, guid, direction, depth)
}
