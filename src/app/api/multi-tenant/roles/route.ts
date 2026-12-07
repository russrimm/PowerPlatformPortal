/**
 * GET    /api/multi-tenant/roles               — list all per-tenant role overrides
 * POST   /api/multi-tenant/roles               — grant a per-tenant role
 * DELETE /api/multi-tenant/roles?email&tenantId — revoke a per-tenant role
 *
 * All operations require `rbac.manage` (admin) and write to the audit log.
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
  listAllOverrides,
  revokeRole,
  TenantRoleAuditError,
} from '@/lib/rbac/tenant-rbac'
import { GrantRoleSchema, RevokeRoleSchema } from '@/lib/schemas/multi-tenant'
import { logSensitiveActionFailure, persistAuditOutcome } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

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

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const permDenied = requirePermission(session, 'rbac.view')
  if (permDenied) return permDenied

  const overrides = await listAllOverrides()
  return NextResponse.json({ overrides })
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

  try {
    await grantRole({
      email: parsed.data.email,
      tenantId: parsed.data.tenantId,
      role: parsed.data.role,
      actorEmail: getUserEmail(session),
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
