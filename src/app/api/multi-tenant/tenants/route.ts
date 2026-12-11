/**
 * GET  /api/multi-tenant/tenants               — list registered tenants
 * POST /api/multi-tenant/tenants               — register a new secondary tenant (admin)
 */
import { NextRequest, NextResponse } from 'next/server'
import {
  verifyAuth,
  UNAUTHORIZED_RESPONSE,
  requirePermission,
  requireCsrf,
  getUserEmail,
} from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { listTenants, addTenant } from '@/lib/tenants/registry'
import { hasPermission } from '@/lib/rbac'
import { requireOperatorTenant, resolveTenantAccess } from '@/lib/rbac/tenant-rbac'
import { AddTenantSchema } from '@/lib/schemas/multi-tenant'
import { logSensitiveActionFailure, persistAuditOutcome } from '@/lib/securityAudit'

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const tenants = await listTenants()

  // Resolve effective role per tenant so the switcher can show it. A tenant the
  // caller is not admitted to is not listed, and credential references are shown
  // only to callers who can manage the tenant.
  const decorated = (await Promise.all(
    tenants.map(async (t) => {
      const access = await resolveTenantAccess(session, t.tenantId)
      if (access.role === null) return null
      const canManage = hasPermission(access.role, 'rbac.manage')
      return {
        ...t,
        ...(canManage ? {} : { appOnlyClientId: undefined, appOnlySecretRef: undefined }),
        effectiveRole: access.role,
        hasExplicitOverride: access.explicit,
      }
    })
  )).filter((t) => t !== null)

  return NextResponse.json({ tenants: decorated })
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const permDenied = requirePermission(session, 'rbac.manage')
  if (permDenied) return permDenied

  const operatorDenied = requireOperatorTenant(session)
  if (operatorDenied) return operatorDenied

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = AddTenantSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const auditBase = {
    request,
    session,
    operation: 'multi_tenant.tenant.register',
    service: 'multi-tenant' as const,
    targetType: 'tenant',
    targetId: parsed.data.tenantId,
  }
  // The Key Vault secret *name* is recorded (it identifies which credential the
  // portal will use for this tenant), never a secret value. displayName is
  // caller-supplied free text and is excluded.
  const auditDetails = {
    authMode: parsed.data.authMode,
    appOnlyClientId: parsed.data.appOnlyClientId,
    appOnlySecretRef: parsed.data.appOnlySecretRef,
    hasDomain: Boolean(parsed.data.domain),
  }

  let tenant: Awaited<ReturnType<typeof addTenant>>
  try {
    tenant = await addTenant({
      ...parsed.data,
      addedBy: getUserEmail(session) ?? undefined,
    })
  } catch (err) {
    await logSensitiveActionFailure({ ...auditBase, error: err, details: auditDetails })
    return toClientError(err, { fallback: "Failed to register tenant" })
  }
  // The registration is already saved; if its audit record cannot be, say so.
  const auditRecorded = await persistAuditOutcome({ ...auditBase, resultStatus: 'success', details: auditDetails })
  return NextResponse.json({ tenant, auditRecorded }, { status: 201 })
}
