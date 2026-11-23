/**
 * GET /api/multi-tenant/lighthouse/discover
 *
 * Discover customer tenants from the operator's home tenant via Microsoft Graph:
 *   - GDAP (Granular Delegated Admin Privileges) — `/v1.0/tenantRelationships/delegatedAdminRelationships`
 *   - Microsoft 365 Lighthouse managed tenants — `/beta/tenantRelationships/managedTenants`
 *
 * Both calls go through the signed-in user's delegated Graph token. Results
 * are merged, de-duplicated, and annotated with `alreadyRegistered` so the
 * admin UI can offer a one-click register flow for new tenants.
 *
 * Failures from either source are reported in the `errors` array — the call
 * never throws on a partial failure.
 */
import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDelegatedGraphToken, DelegatedAuthError } from '@/lib/delegatedGraph'
import { fetchAllGraphPages } from '@/lib/graphPagination'
import { listTenants } from '@/lib/tenants/registry'
import { toClientError } from '@/lib/api-errors'

interface DiscoveredTenant {
  tenantId: string
  displayName: string
  domain?: string
  source: 'gdap' | 'lighthouse'
  /** Active GDAP relationship status, when source = 'gdap'. */
  relationshipStatus?: string
  alreadyRegistered: boolean
}

interface DelegatedAdminRelationship {
  id?: string
  displayName?: string
  status?: string
  customer?: { tenantId?: string; displayName?: string }
}

interface ManagedTenant {
  tenantId?: string
  displayName?: string
  defaultDomainName?: string
}

/**
 * Fetch a Graph collection, following `@odata.nextLink` up to a cap.
 *
 * An MSP's customer list is unbounded, and both counts this route returns are
 * derived from it — so stopping at page one reports the wrong number of
 * customer tenants, not merely a short list. The walk is capped, and a capped
 * walk is reported via `complete: false` rather than passed off as the whole set.
 */
async function graphGetAll<T>(
  url: string,
  token: string,
  label: string
): Promise<{ ok: true; items: T[]; complete: boolean } | { ok: false; status: number; error: string }> {
  try {
    const { items, complete } = await fetchAllGraphPages<T>(
      url,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      { maxPages: 10, label }
    )
    return { ok: true, items, complete }
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 0
    const message = err instanceof Error ? err.message : 'fetch failed'
    console.error(`[Lighthouse Discover] ${label} failed:`, err)
    return { ok: false, status, error: message.slice(0, 200) }
  }
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Reading partner relationships exposes customer info; gate on rbac.view at minimum.
  const permDenied = requirePermission(session, 'rbac.view')
  if (permDenied) return permDenied

  let token: string
  try {
    token = await getDelegatedGraphToken()
  } catch (err) {
    if (err instanceof DelegatedAuthError) {
      return NextResponse.json({ error: 'reauth_required' }, { status: 401 })
    }
    return toClientError(err, { fallback: "Failed to acquire Graph token", status: 500 })
  }

  const [gdapResult, lighthouseResult, registered] = await Promise.all([
    graphGetAll<DelegatedAdminRelationship>(
      "https://graph.microsoft.com/v1.0/tenantRelationships/delegatedAdminRelationships?$select=id,displayName,status,customer&$filter=status eq 'active'&$top=200",
      token,
      'gdap'
    ),
    graphGetAll<ManagedTenant>(
      'https://graph.microsoft.com/beta/tenantRelationships/managedTenants?$select=tenantId,displayName,defaultDomainName&$top=200',
      token,
      'lighthouse'
    ),
    listTenants(),
  ])

  const registeredIds = new Set(registered.map((t) => t.tenantId))
  const merged = new Map<string, DiscoveredTenant>()
  const errors: Array<{ source: 'gdap' | 'lighthouse'; status: number; error: string }> = []
  let complete = true

  if (gdapResult.ok) {
    complete = complete && gdapResult.complete
    for (const rel of gdapResult.items) {
      const id = rel.customer?.tenantId
      if (!id) continue
      if (!merged.has(id)) {
        merged.set(id, {
          tenantId: id,
          displayName: rel.customer?.displayName || rel.displayName || id,
          source: 'gdap',
          relationshipStatus: rel.status,
          alreadyRegistered: registeredIds.has(id),
        })
      }
    }
  } else {
    complete = false
    errors.push({ source: 'gdap', status: gdapResult.status, error: gdapResult.error })
  }

  if (lighthouseResult.ok) {
    complete = complete && lighthouseResult.complete
    for (const t of lighthouseResult.items) {
      const id = t.tenantId
      if (!id) continue
      const existing = merged.get(id)
      if (existing) {
        // Lighthouse usually has the friendliest display name + domain.
        existing.displayName = t.displayName || existing.displayName
        existing.domain = t.defaultDomainName || existing.domain
      } else {
        merged.set(id, {
          tenantId: id,
          displayName: t.displayName || id,
          domain: t.defaultDomainName,
          source: 'lighthouse',
          alreadyRegistered: registeredIds.has(id),
        })
      }
    }
  } else {
    complete = false
    errors.push({ source: 'lighthouse', status: lighthouseResult.status, error: lighthouseResult.error })
  }

  const discovered = Array.from(merged.values()).sort((a, b) =>
    a.displayName.localeCompare(b.displayName)
  )

  return NextResponse.json({
    discovered,
    newCount: discovered.filter((t) => !t.alreadyRegistered).length,
    totalCount: discovered.length,
    // The counts above describe what we retrieved. When this is false, more
    // customer tenants exist upstream than are represented here.
    complete,
    errors,
  })
}
