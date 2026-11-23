/**
 * GET  /api/multi-tenant/active-tenant — return the operator's current active tenant
 * POST /api/multi-tenant/active-tenant — sticky-switch the active tenant
 *
 * Writes the active-tenant cookie so subsequent server-rendered pages and
 * Graph calls scoped via `getActiveTenantId()` resolve to the new tenant.
 */
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requireCsrf } from '@/lib/api-auth'
import { getActiveTenantId, setActiveTenantCookie } from '@/lib/dal/tenant-context'
import { getTenant } from '@/lib/tenants/registry'
import { requireTenantPermission } from '@/lib/rbac/tenant-rbac'
import { SetActiveTenantSchema } from '@/lib/schemas/multi-tenant'
import { toClientError } from '@/lib/api-errors'

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const tenantId = await getActiveTenantId()
    return NextResponse.json({ tenantId })
  } catch (err) {
    return toClientError(err, { fallback: "No active tenant", status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = SetActiveTenantSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const tenant = await getTenant(parsed.data.tenantId)
  if (!tenant) {
    return NextResponse.json({ error: 'Tenant not registered' }, { status: 404 })
  }
  const tenantDenied = await requireTenantPermission(session, tenant.tenantId, 'portal.read')
  if (tenantDenied) return tenantDenied

  await setActiveTenantCookie(parsed.data.tenantId)
  return NextResponse.json({ ok: true, tenantId: parsed.data.tenantId })
}
