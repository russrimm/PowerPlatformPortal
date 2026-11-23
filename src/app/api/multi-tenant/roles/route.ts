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
} from '@/lib/rbac/tenant-rbac'
import { GrantRoleSchema, RevokeRoleSchema } from '@/lib/schemas/multi-tenant'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

// tenant-rbac maintains its own append-only JSONL sink, but privileged-role
// changes also belong in the portal-wide audit trail so they surface alongside
// every other sensitive action.
const TENANT_RBAC_UPSTREAM = 'portal/rbac/tenant-overrides'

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
    throw err
  }

  await logSensitiveActionSuccess({
    request,
    session,
    operation: 'TenantRoleGrant',
    service: 'Portal',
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
  return NextResponse.json({ ok: true })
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
    throw err
  }

  await logSensitiveActionSuccess({
    request,
    session,
    operation: 'TenantRoleRevoke',
    service: 'Portal',
    targetType: 'tenantRoleOverride',
    targetId: parsed.data.tenantId,
    details: {
      upstreamApi: TENANT_RBAC_UPSTREAM,
      actorRole: getRoleFromSession(session),
    },
  })
  return NextResponse.json({ ok: true })
}
