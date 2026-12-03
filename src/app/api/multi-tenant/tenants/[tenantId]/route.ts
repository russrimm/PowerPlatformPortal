/**
 * DELETE /api/multi-tenant/tenants/[tenantId]              — remove tenant (admin)
 * POST   /api/multi-tenant/tenants/[tenantId]/health-check — run an immediate health probe
 */
import { NextRequest, NextResponse } from 'next/server'
import {
  verifyAuth,
  UNAUTHORIZED_RESPONSE,
  requirePermission,
  requireCsrf,
} from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { removeTenant, getTenant } from '@/lib/tenants/registry'
import { GUID_RE } from '@/lib/validators'
import { logSensitiveActionFailure, persistAuditOutcome } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { requireOperatorTenant } from '@/lib/rbac/tenant-rbac'

const TENANT_REGISTRY_UPSTREAM = 'portal/tenants/registry'

interface RouteContext {
  params: Promise<{ tenantId: string }>
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const permDenied = requirePermission(session, 'rbac.manage')
  if (permDenied) return permDenied

  const operatorDenied = requireOperatorTenant(session)
  if (operatorDenied) return operatorDenied

  const { tenantId } = await params
  if (!tenantId || !GUID_RE.test(tenantId)) {
    return NextResponse.json({ error: 'Invalid tenantId (must be a GUID)' }, { status: 400 })
  }
  const existing = await getTenant(tenantId)
  if (!existing) {
    return NextResponse.json({ error: 'Tenant not found' }, { status: 404 })
  }
  if (existing.isHome) {
    return NextResponse.json({ error: 'Cannot remove the home tenant' }, { status: 400 })
  }
  try {
    await removeTenant(tenantId)
  } catch (err) {
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'MultiTenantRegistryRemove',
      service: 'Portal',
      targetType: 'tenant',
      targetId: tenantId,
      error: err,
      details: {
        upstreamApi: TENANT_REGISTRY_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(err, { fallback: "Failed to remove tenant" })
  }
  // Removing a tenant drops the portal's entire management relationship with
  // it, including every per-tenant role override scoped to it. The removal is
  // already saved; if its audit record cannot be, say so.
  const auditRecorded = await persistAuditOutcome({
    request,
    session,
    operation: 'MultiTenantRegistryRemove',
    service: 'Portal',
    resultStatus: 'success',
    targetType: 'tenant',
    targetId: tenantId,
    details: {
      upstreamApi: TENANT_REGISTRY_UPSTREAM,
      actorRole: getRoleFromSession(session),
    },
  })
  return NextResponse.json({ ok: true, auditRecorded })
}
