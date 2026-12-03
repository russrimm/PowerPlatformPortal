/**
 * GET /api/admin/storage-health
 *
 * Authenticated readiness for the portal's persistence: whether sessions, saved
 * settings, audit data and the local data files will survive a restart, and
 * whether each configured backend (Redis, Cosmos DB, local directories) is
 * reachable and authorized right now.
 *
 * Administrators only (`rbac.manage`, the same permission as the Tenants &
 * roles page) from the operator tenant (`HOME_TENANT_ID`). Signed-out callers
 * get 401 and other roles or tenants get 403 before any
 * backend is contacted. The unauthenticated liveness probe stays at
 * `/api/auth/check` and reveals nothing about storage.
 *
 * Read-only: Redis gets one short-lived canary key, Cosmos DB gets reads only,
 * local directories get one canary file. Results are cached briefly, so
 * repeated calls (and `?refresh=1`) cannot be used to hammer a backend. The
 * response carries status and reason codes only: no connection strings, host
 * names, keys, tokens, tenant IDs, paths or upstream error text.
 */
import { NextRequest, NextResponse } from 'next/server'

import { UNAUTHORIZED_RESPONSE, requirePermission, verifyAuth } from '@/lib/api-auth'
import { requireOperatorTenant } from '@/lib/rbac/tenant-rbac'
import { getStorageHealth } from '@/lib/storageHealth/service'

const responseHeaders = { 'Cache-Control': 'private, no-store' }

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'rbac.manage')
  if (denied) return denied
  // Deployment-wide infrastructure health is not one tenant's data.
  const operatorDenied = requireOperatorTenant(session)
  if (operatorDenied) return operatorDenied

  const refresh = new URL(request.url).searchParams.get('refresh') === '1'
  try {
    return NextResponse.json(await getStorageHealth({ refresh }), { headers: responseHeaders })
  } catch {
    // The service reduces every backend failure to a status. Anything thrown here is a defect,
    // and its message could carry connection detail, so it is neither returned nor logged.
    console.error('[storage-health] The storage health check failed unexpectedly.')
    return NextResponse.json({ error: 'Storage health is unavailable.' }, { status: 500, headers: responseHeaders })
  }
}
