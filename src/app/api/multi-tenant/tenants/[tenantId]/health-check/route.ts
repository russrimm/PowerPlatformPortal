/**
 * POST /api/multi-tenant/tenants/[tenantId]/health-check
 *
 * Probe a tenant by calling Microsoft Graph `/v1.0/organization` with the
 * tenant-scoped token. Latency + status are persisted to the registry so the
 * sidebar switcher can render a fresh health badge.
 *
 * The probe uses the operator's stored credentials for the tenant, so the caller
 * must be admitted to that tenant (its own identity or the operator tenant).
 */
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission } from '@/lib/api-auth'
import { requireTenantPermission } from '@/lib/rbac/tenant-rbac'
import { getTenant, updateTenantHealth } from '@/lib/tenants/registry'
import { tenantGraphFetch } from '@/lib/tenants/tenantFetch'
import type { TenantHealth } from '@/lib/tenants/types'
import { GUID_RE } from '@/lib/validators'

interface RouteContext {
  params: Promise<{ tenantId: string }>
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const { tenantId } = await params
  if (!tenantId || !GUID_RE.test(tenantId)) {
    return NextResponse.json({ error: 'Invalid tenantId (must be a GUID)' }, { status: 400 })
  }
  const tenantDenied = await requireTenantPermission(session, tenantId, 'portal.read')
  if (tenantDenied) return tenantDenied
  const tenant = await getTenant(tenantId)
  if (!tenant) {
    return NextResponse.json({ error: 'Tenant not found' }, { status: 404 })
  }
  if (!tenant.isHome && tenant.authMode === 'delegated') {
    return NextResponse.json({ error: 'Use the read-only Azure browser to check this tenant. Graph health probes are not supported.' }, { status: 501 })
  }

  const startedAt = Date.now()
  let health: TenantHealth
  try {
    await tenantGraphFetch(tenantId, '/v1.0/organization?$select=id,displayName', {
      timeoutMs: 8000,
    })
    const latency = Date.now() - startedAt
    health = {
      status: latency > 5000 ? 'degraded' : latency > 2000 ? 'slow' : 'healthy',
      latencyMs: latency,
      checkedAt: new Date().toISOString(),
    }
  } catch (err) {
    const error = err as Error & { status?: number }
    const latency = Date.now() - startedAt
    const unauthorized = error.status === 401 || error.status === 403
    health = {
      status: unauthorized ? 'unauthorized' : 'degraded',
      latencyMs: latency,
      checkedAt: new Date().toISOString(),
      message: unauthorized ? 'Unauthorized' : 'Tenant health check failed',
    }
  }

  await updateTenantHealth(tenantId, health)
  return NextResponse.json({ tenantId, health })
}
