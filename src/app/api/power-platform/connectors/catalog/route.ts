// GET /api/power-platform/connectors/catalog
// Returns the global Power Platform connector catalog with ACP (Admin Connector Policy) status.
//
// Connector catalog: api.powerapps.com/providers/Microsoft.PowerApps/scopes/admin/apis
// ACP policies:      api.bap.microsoft.com/.../adminConnectorPolicies

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getBapTokenForUser, getPowerAppsTokenForUser } from '@/lib/graphClient'
import { cache10min, scopeCacheKey } from '@/lib/cache'


interface RawConnector {
  id?: string
  name?: string
  type?: string
  properties?: {
    displayName?: string
    iconUri?: string
    iconUrl?: string
    publisher?: string
    tier?: string
    connectorType?: string
    capabilities?: string[]
    createdTime?: string
    changedTime?: string
    description?: string
  }
}

interface AcpPolicy {
  connectorId?: string
  connectorName?: string
  policyType?: string
  [key: string]: unknown
}

const CATALOG_BASE = 'https://api.powerapps.com'

/** The tenant-wide `scopes/admin/apis` route is not enabled in every tenant and answers
 *  404 with an empty body there. `apis?$filter=environment eq '~Default'` returns the
 *  same shaped payload (id / properties.displayName / properties.iconUri) and is the
 *  endpoint the per-environment connector list already uses successfully. */
function catalogUrl(environmentFilter?: string): string {
  const params = new URLSearchParams({
    'api-version': '2016-11-01',
    'showApisWithToS': 'true',
    'hideDlpExemptApis': 'false',
  })
  if (environmentFilter) params.set('$filter', `environment eq '${environmentFilter}'`)
  const path = environmentFilter
    ? 'providers/Microsoft.PowerApps/apis'
    : 'providers/Microsoft.PowerApps/scopes/admin/apis'
  return `${CATALOG_BASE}/${path}?${params}`
}

type CatalogFetchResult =
  | { ok: true; items: RawConnector[] }
  | { ok: false; status: number; detail: string }

async function fetchApis(token: string, environmentFilter?: string): Promise<CatalogFetchResult> {
  const res = await fetch(catalogUrl(environmentFilter), {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    const text = await res.text()
    return { ok: false, status: res.status, detail: text.substring(0, 200) }
  }
  const data = await res.json()
  return { ok: true, items: Array.isArray(data.value) ? (data.value as RawConnector[]) : [] }
}

async function fetchConnectorCatalog(): Promise<RawConnector[]> {
  const token = await getPowerAppsTokenForUser()

  let result = await fetchApis(token)
  if (!result.ok || result.items.length === 0) {
    const fallback = await fetchApis(token, '~Default')
    if (!fallback.ok) {
      const failure = result.ok ? fallback : result
      throw new Error(`Connector catalog fetch failed (${failure.status}): ${failure.detail}`)
    }
    result = fallback
  }

  // Deduplicate
  const seen = new Set<string>()
  return result.items.filter((c) => {
    const key = c.id ?? c.name
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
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

export async function GET(_request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const TENANT_ID = session.user?.tenantId

  if (!TENANT_ID) {
    return NextResponse.json({ error: 'Sign in again to establish the account organization.' }, { status: 401 })
  }

  const [catalogResult, acpResult] = await Promise.allSettled([
    cache10min(scopeCacheKey('pp:connector-catalog', session), fetchConnectorCatalog),
    cache10min(scopeCacheKey(`pp:acp-policies:${TENANT_ID}`, session), () => fetchAcpPolicies(TENANT_ID!)),
  ])

  const rawConnectors = catalogResult.status === 'fulfilled' ? catalogResult.value : []
  const acpPolicies = acpResult.status === 'fulfilled' ? acpResult.value : []

  // Build ACP lookup: connectorId (lowercased) → policyType
  const acpMap = new Map<string, string>()
  for (const policy of acpPolicies) {
    const key = (policy.connectorId ?? policy.connectorName ?? '').toLowerCase()
    if (key) acpMap.set(key, policy.policyType ?? 'Unknown')
  }

  // Shape and merge
  const value = rawConnectors.map((c) => {
    const nameKey = (c.name ?? '').toLowerCase()
    const idKey = (c.id ?? '').toLowerCase()
    const acpStatus = acpMap.get(idKey) ?? acpMap.get(nameKey) ?? 'NotConfigured'
    return {
      id: c.id,
      name: c.name,
      type: c.type,
      displayName: c.properties?.displayName ?? c.name,
      iconUri: c.properties?.iconUri ?? c.properties?.iconUrl,
      publisher: c.properties?.publisher ?? 'Microsoft',
      tier: c.properties?.tier ?? 'Standard',
      connectorType: c.properties?.connectorType,
      capabilities: c.properties?.capabilities ?? [],
      createdTime: c.properties?.createdTime,
      changedTime: c.properties?.changedTime,
      description: c.properties?.description,
      acpStatus,
    }
  })

  return NextResponse.json({
    value,
    total: value.length,
    catalogError: catalogResult.status === 'rejected' ? String(catalogResult.reason) : undefined,
    acpError: acpResult.status === 'rejected' ? String(acpResult.reason) : undefined,
  })
}
