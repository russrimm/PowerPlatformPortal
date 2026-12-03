/**
 * GET    /api/multi-tenant/roles               — list per-tenant role overrides for tenants the caller may view
 * POST   /api/multi-tenant/roles               — grant a per-tenant role
 * DELETE /api/multi-tenant/roles?email&tenantId — revoke a per-tenant role
 *
 * Changes require `rbac.manage` and an identity admitted to the target tenant
 * (its own tenant or the operator tenant), and write to the audit log.
 */
import { NextRequest, NextResponse } from 'next/server'
import {
  verifyAuth,
  UNAUTHORIZED_RESPONSE,
  requirePermission,
  requireCsrf,
  getUserEmail,
} from '@/lib/api-auth'
import {
  grantRole,
  hasTenantPermission,
  isOperatorTenantSession,
  listAllOverrides,
  revokeRole,
  TenantRoleAuditError,
} from '@/lib/rbac/tenant-rbac'
import { GrantRoleSchema, RevokeRoleSchema } from '@/lib/schemas/multi-tenant'
import { logSensitiveActionFailure, persistAuditOutcome } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { getTenant } from '@/lib/tenants/registry'
import type { Session } from 'next-auth'

// tenant-rbac keeps its own append-only JSONL log and refuses a change it
// cannot record (the entry is written first). The portal-wide audit trail also
// gets a record so role changes surface alongside every other sensitive action;
// that record is written after the change, so if it cannot be saved the change
// stands and the response says so (`auditRecorded: false`).
const TENANT_RBAC_UPSTREAM = 'portal/rbac/tenant-overrides'

function roleAuditUnavailable(error: TenantRoleAuditError) {
  return NextResponse.json(
    { error: error.message, code: error.code, changeApplied: false },
    { status: 503 }
  )
}

/**
 * A role earned from one tenant's claims governs that tenant only. Managing
 * roles in a tenant therefore needs the tenant to be registered and the caller
 * to be issued by it or by the operator tenant.
 */
async function requireTenantManagement(session: Session, tenantId: string): Promise<NextResponse | null> {
  const tenant = await getTenant(tenantId)
  const own = tenant && session.user?.tenantId?.toLowerCase() === tenant.tenantId.toLowerCase()
  if (!tenant || !(own || isOperatorTenantSession(session))) {
    return NextResponse.json({ error: 'Forbidden', message: 'Insufficient permissions for this tenant.' }, { status: 403 })
  }
  return null
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const permDenied = requirePermission(session, 'rbac.view')
  if (permDenied) return permDenied

  const all = await listAllOverrides()
  const visible = new Map<string, boolean>()
  for (const tenantId of new Set(all.map((o) => o.tenantId.toLowerCase()))) {
    visible.set(tenantId, await hasTenantPermission(session, tenantId, 'rbac.view'))
  }
  return NextResponse.json({ overrides: all.filter((o) => visible.get(o.tenantId.toLowerCase())) })
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const permDenied = requirePermission(session, 'rbac.manage')
  if (permDenied) return permDenied

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const parsed = GrantRoleSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const tenantDenied = await requireTenantManagement(session, parsed.data.tenantId)
  if (tenantDenied) return tenantDenied

  try {
    await grantRole({
      email: parsed.data.email,
      tenantId: parsed.data.tenantId,
      role: parsed.data.role,
      actorEmail: getUserEmail(session),
      identityTenantId: parsed.data.identityTenantId,
      objectId: parsed.data.objectId,
    })
  } catch (err) {
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'TenantRoleGrant',
      service: 'Portal',
      targetType: 'tenantRoleOverride',
      targetId: parsed.data.tenantId,
      error: err,
      details: {
        upstreamApi: TENANT_RBAC_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    if (err instanceof TenantRoleAuditError) return roleAuditUnavailable(err)
    throw err
  }

  const auditRecorded = await persistAuditOutcome({
    request,
    session,
    operation: 'TenantRoleGrant',
    service: 'Portal',
    resultStatus: 'success',
    targetType: 'tenantRoleOverride',
    targetId: parsed.data.tenantId,
    details: {
      upstreamApi: TENANT_RBAC_UPSTREAM,
      actorRole: getRoleFromSession(session),
      // The granted role is the whole point of the record; the grantee is
      // identified by the first-class actor/target fields.
      action: parsed.data.role,
    },
  })
  return NextResponse.json({ ok: true, auditRecorded })
}

export async function DELETE(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const permDenied = requirePermission(session, 'rbac.manage')
  if (permDenied) return permDenied

  const { searchParams } = new URL(request.url)
  const parsed = RevokeRoleSchema.safeParse({
    email: searchParams.get('email') ?? '',
    tenantId: searchParams.get('tenantId') ?? '',
  })
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', issues: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const tenantDenied = await requireTenantManagement(session, parsed.data.tenantId)
  if (tenantDenied) return tenantDenied

  try {
    await revokeRole({
      email: parsed.data.email,
      tenantId: parsed.data.tenantId,
      actorEmail: getUserEmail(session),
    })
  } catch (err) {
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'TenantRoleRevoke',
      service: 'Portal',
      targetType: 'tenantRoleOverride',
      targetId: parsed.data.tenantId,
      error: err,
      details: {
        upstreamApi: TENANT_RBAC_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    if (err instanceof TenantRoleAuditError) return roleAuditUnavailable(err)
    throw err
  }

  const auditRecorded = await persistAuditOutcome({
    request,
    session,
    operation: 'TenantRoleRevoke',
    service: 'Portal',
    resultStatus: 'success',
    targetType: 'tenantRoleOverride',
    targetId: parsed.data.tenantId,
    details: {
      upstreamApi: TENANT_RBAC_UPSTREAM,
      actorRole: getRoleFromSession(session),
    },
  })
  return NextResponse.json({ ok: true, auditRecorded })
}
