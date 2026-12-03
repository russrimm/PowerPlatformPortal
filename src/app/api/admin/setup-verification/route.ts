/**
 * /api/admin/setup-verification
 *
 * Read-only readiness checks for the live integrations, run on demand by a
 * portal administrator. The point is to turn "configured" into "verified" with
 * evidence: for each Microsoft service the portal uses, does the signed-in
 * administrator's delegated token work, and what exactly stops it when it does
 * not (consent, MFA, a role, a setting, storage).
 *
 * - GET returns the fixed catalog of checks and runs nothing.
 * - POST runs them. Signed-out callers get 401 and any role without
 *   `rbac.manage` gets 403 before a token is requested. POST also needs a CSRF
 *   token, a tenant the caller is authorized for, a free run slot, and at least
 *   15 seconds since the caller's last run.
 *
 * Every probe is read-only: tokens are requested for the signed-in user, and the
 * only calls made are the allowlisted GETs and one read-only top-1 Resource
 * Query (see `readOnlyHttp.ts`). Credit reports are never submitted. The
 * response carries statuses, reason codes and fixed facts only: no tokens,
 * tenant or object IDs, user names, host names, setting values or upstream text.
 */
import { NextRequest, NextResponse } from 'next/server'

import { UNAUTHORIZED_RESPONSE, FORBIDDEN_RESPONSE, requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { getSetupVerificationCatalog } from '@/lib/setupVerification/catalog'
import { beginRun } from '@/lib/setupVerification/runGuard'
import { runSetupVerification } from '@/lib/setupVerification/runner'
import { createServerDeps } from '@/lib/setupVerification/server'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'rbac.manage')
  if (denied) return denied
  return NextResponse.json(getSetupVerificationCatalog(), { headers })
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'rbac.manage')
  if (denied) return denied
  const csrf = requireCsrf(request)
  if (csrf) return csrf

  let tenantId: string
  let runKey: string
  try {
    // The selected tenant must be registered, and the caller must hold the permission in it.
    const context = await authorizeTenant('rbac.manage')
    tenantId = context.tenantId
    runKey = `${context.tenantId}:${context.userId}`
  } catch (error) {
    if (error instanceof TenantAccessError) {
      if (error.status === 401) return UNAUTHORIZED_RESPONSE()
      if (error.requiredPermission) return FORBIDDEN_RESPONSE(error.requiredPermission)
      return NextResponse.json(
        { error: 'Forbidden', code: 'tenant_not_authorized' },
        { status: 403, headers },
      )
    }
    console.error('[SetupVerification] Tenant authorization failed unexpectedly.')
    return NextResponse.json({ error: 'Setup verification is unavailable.' }, { status: 500, headers })
  }

  const grant = beginRun(runKey)
  if (!grant.ok) {
    return NextResponse.json(
      {
        error: grant.code === 'run_in_progress'
          ? 'A verification run is already in progress. Wait for it to finish.'
          : 'A verification was started a moment ago. Wait a few seconds before running it again.',
        code: grant.code,
      },
      { status: 429, headers: { ...headers, 'Retry-After': String(grant.retryAfterSeconds) } },
    )
  }

  try {
    const report = await runSetupVerification(createServerDeps({ selectedTenantId: tenantId }))
    console.info(`[SetupVerification] Run finished: ${report.summary.overall}, ${report.summary.passed} of ${report.summary.automated} passed.`)
    return NextResponse.json(report, { headers })
  } catch {
    // Probe failures are statuses in the report. Anything thrown here is a defect, and its message could carry detail.
    console.error('[SetupVerification] The verification run failed unexpectedly.')
    return NextResponse.json({ error: 'Setup verification is unavailable.' }, { status: 500, headers })
  } finally {
    grant.finish()
  }
}
