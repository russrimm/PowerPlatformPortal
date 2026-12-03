// GET /api/power-platform/connectors/catalog
// Returns the Power Platform connector catalog the signed-in user's token can list, following the
// service's paging so the full list (1,600+ connectors in a typical tenant) is returned, not page one.
//
// Connector catalog: api.powerapps.com/providers/Microsoft.PowerApps/scopes/admin/apis
// ACP policies:      api.bap.microsoft.com/.../adminConnectorPolicies
//
// `?refresh=1` skips the 10-minute cache. Only a complete catalog is cached, so a partial result is
// retried on the next request instead of being served for ten minutes.

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getBapTokenForUser, getPowerAppsTokenForUser } from '@/lib/graphClient'
import { cache10min, keyForRefresh, readCachedValue, scopeCacheKey, writeCachedValue } from '@/lib/cache'
import {
  CatalogUpstreamError,
  decodeCatalogSnapshot,
  encodeCatalogSnapshot,
  loadConnectorCatalog,
  type CatalogSnapshot,
} from '@/lib/power-platform/connectorCatalogLoader'
import type { CatalogPayload } from '@/lib/power-platform/connectorCatalog'

const CATALOG_CACHE_TTL_SECONDS = 600

interface AcpPolicy {
  connectorId?: string
  connectorName?: string
  policyType?: string
  [key: string]: unknown
}

async function loadCatalog(cacheKey: string, refresh: boolean): Promise<CatalogSnapshot> {
  if (!refresh) {
    const cached = decodeCatalogSnapshot(await readCachedValue<string>(cacheKey))
    if (cached) return cached
  }
  const token = await getPowerAppsTokenForUser()
  const snapshot = await loadConnectorCatalog({ token })
  if (snapshot.complete && snapshot.connectors.length > 0) {
    await writeCachedValue(cacheKey, encodeCatalogSnapshot(snapshot), CATALOG_CACHE_TTL_SECONDS)
  }
  return snapshot
}

async function fetchAcpPolicies(tenantId: string): Promise<AcpPolicy[]> {
  const token = await getBapTokenForUser()
  const url = `https://api.bap.microsoft.com/providers/PowerPlatform.Governance/v1/tenants/${tenantId}/adminConnectorPolicies`
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    throw new Error(`ACP policies fetch failed (${res.status})`)
  }
  const data = await res.json()
  return Array.isArray(data.value) ? data.value : (Array.isArray(data) ? data : [])
}

/**
 * Maps a failed catalog read to a body the page can classify with `resolveAccessState`. A denial from
 * Power Apps is answered 403 (never 401, which the client reads as an expired portal session), and every
 * other upstream failure is a 502 the page presents as "could not be read right now".
 */
function catalogFailure(error: unknown): NextResponse {
  if (error instanceof CatalogUpstreamError) {
    console.error('[Connector catalog]', error.message)
    if (error.status === 401 || error.status === 403) {
      return NextResponse.json(
        { error: 'Power Apps denied access to the connector catalog for this account.', code: 'inventory_forbidden' },
        { status: 403 },
      )
    }
    return NextResponse.json(
      { error: 'The connector catalog could not be read. Try again shortly.', code: 'inventory_unavailable' },
      { status: 502 },
    )
  }
  return toClientError(error, {
    fallback: 'The connector catalog could not be read. Try again shortly.',
    status: 502,
    extra: { code: 'inventory_unavailable' },
    logPrefix: 'Connector catalog',
  })
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const TENANT_ID = session.user?.tenantId

  if (!TENANT_ID) {
    return NextResponse.json({ error: 'Sign in again to establish the account organization.' }, { status: 401 })
  }

  const refresh = new URL(request.url).searchParams.get('refresh') === '1'
  const catalogKey = scopeCacheKey('pp:connector-catalog:v2', session)
  const acpKey = await keyForRefresh(scopeCacheKey(`pp:acp-policies:${TENANT_ID}`, session), refresh)

  const [catalogResult, acpResult] = await Promise.allSettled([
    loadCatalog(catalogKey, refresh),
    cache10min(acpKey, () => fetchAcpPolicies(TENANT_ID)),
  ])

  if (catalogResult.status === 'rejected') return catalogFailure(catalogResult.reason)
  const snapshot = catalogResult.value

  const acpPolicies = acpResult.status === 'fulfilled' ? acpResult.value : []

  // Build ACP lookup: connectorId (lowercased) → policyType
  const acpMap = new Map<string, string>()
  for (const policy of acpPolicies) {
    const key = (policy.connectorId ?? policy.connectorName ?? '').toLowerCase()
    if (key) acpMap.set(key, policy.policyType ?? 'Unknown')
  }

  const value = snapshot.connectors.map((connector) => ({
    ...connector,
    acpStatus: acpMap.get(connector.id.toLowerCase()) ?? acpMap.get(connector.name.toLowerCase()) ?? 'NotConfigured',
  }))

  const payload: CatalogPayload = {
    value,
    total: value.length,
    complete: snapshot.complete,
    ...(snapshot.partialReason ? { partialReason: snapshot.partialReason } : {}),
    pagesFetched: snapshot.pagesFetched,
    source: snapshot.source,
    ...(acpResult.status === 'rejected' ? { acpError: 'Connector policy status could not be read.' } : {}),
  }
  return NextResponse.json(payload)
}
