import { NextRequest, NextResponse } from 'next/server'
import type { Session } from 'next-auth'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import {
  EnvironmentLimitPlanError,
  issueEnvironmentLimitPlan,
  requireEnvironmentLimitPlanKey,
  verifyEnvironmentLimitPlan,
} from '@/lib/power-platform/environmentLimitPlan'
import {
  applyEnvironmentOverageLimits,
  EnvironmentScopeError,
  listAdministeredEnvironments,
  type ApplyOverageLimitsSummary,
  type EnvironmentTarget,
} from '@/lib/power-platform/environmentOverageLimits'
import { requireAddonInstalled } from '@/lib/power-platform/payg-guardrails/addonGuard'
import { EnvironmentOverageLimitSchema } from '@/lib/schemas/payg-guardrails'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'

export const runtime = 'nodejs'

interface AuditBase {
  request: NextRequest
  session: Session
  operation: string
  service: string
  targetType: string
  tenantId?: string
}

type AuditDetails = Record<string, string | number | boolean | string[]>

const TENANT_ACCESS_MESSAGES: Record<number, string> = {
  401: 'Sign in again to continue.',
  403: 'You are not allowed to change environment limits for the selected tenant.',
  409: 'Environment limits can be changed only while the home tenant is selected, because the Power Platform API call runs as your home-tenant identity.',
}

/**
 * POST — preview or apply a per-environment Copilot Credit limit and
 * pay-as-you-go overage rule through the Power Platform API.
 *
 * Writes `PUT https://api.powerplatform.com/licensing/allocationsV2`
 * (2024-10-01) for each target and reads every result back with
 * `GET /licensing/allocationsByEnvironment/{id}`, so a status of `verified`
 * means the API reported the requested values. Delegated tokens only: the
 * Power Platform API enforces the signed-in administrator's own roles, and a
 * delegated denial is never retried with app-only credentials.
 *
 * `dryRun` is required. A preview reads and reports; it writes nothing. It
 * also returns a signed, 15-minute `plan` naming the exact environments that
 * would change. An apply must present that plan with the same caller, tenant,
 * targets and settings, and writes only those environments; if any planned
 * environment is no longer in scope the request is rejected with 409.
 *
 * The caller needs `portal.write` in the effective tenant (tenant role
 * overrides apply). The delegated Power Platform token belongs to the user's
 * home-tenant identity, so any other selected tenant is rejected.
 */
export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const auditBase: AuditBase = {
    request,
    session,
    operation: 'Set Power Platform environment Copilot Credit limit and pay-as-you-go overage',
    service: 'PowerPlatform',
    targetType: 'environmentAllocation',
  }

  let dryRun = true
  let details: AuditDetails = {}

  try {
    const parsed = EnvironmentOverageLimitSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
    }
    const body = parsed.data
    dryRun = body.dryRun

    // Tenant-specific role overrides, not the global role, decide the write.
    const tenant = await authorizeTenant('portal.write')
    const tenantId = tenant.tenantId
    auditBase.tenantId = tenantId
    if (tenantId.toLowerCase() !== session.user?.tenantId?.toLowerCase()) {
      throw new TenantAccessError('Environment limits require the home tenant', 409)
    }
    requireEnvironmentLimitPlanKey()

    const notInstalled = await requireAddonInstalled(tenantId)
    if (notInstalled) return notInstalled

    const settings = {
      limitCredits: body.limitCredits,
      payGoOverage: body.payGoOverage,
      tenantPool: body.tenantPool,
      alert: body.alert,
    }
    const planInput = (environmentIds: string[]) => ({
      tenantId,
      actor: tenant.userId,
      scope: body.scope.type,
      environmentIds,
      ...settings,
    })

    let targets: EnvironmentTarget[]
    if (body.dryRun) {
      targets =
        body.scope.type === 'selected'
          ? body.scope.environmentIds.map((environmentId) => ({ environmentId }))
          : await listAdministeredEnvironments()
    } else {
      const plan = body.plan
      if (!plan) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
      await verifyEnvironmentLimitPlan(plan.token, planInput(plan.environmentIds))

      let names = new Map<string, string | undefined>()
      let inScope: Set<string>
      if (body.scope.type === 'selected') {
        inScope = new Set(body.scope.environmentIds)
      } else {
        const current = await listAdministeredEnvironments()
        inScope = new Set(current.map((target) => target.environmentId))
        names = new Map(current.map((target) => [target.environmentId, target.environmentName]))
      }
      const missing = plan.environmentIds.filter((environmentId) => !inScope.has(environmentId))
      if (missing.length > 0) {
        return NextResponse.json(
          {
            error: 'The set of environments changed since the preview. Preview again before applying.',
            missingCount: missing.length,
          },
          { status: 409 }
        )
      }
      targets = plan.environmentIds.map((environmentId) => {
        const environmentName = names.get(environmentId)
        return { environmentId, ...(environmentName ? { environmentName } : {}) }
      })
    }

    details = {
      scopeType: body.scope.type,
      requestedCount: targets.length,
      environmentIds: targets.map((target) => target.environmentId),
      upstreamApi: 'licensing/allocationsV2',
      payGoEnabled: body.payGoOverage,
      tenantPoolEnabled: body.tenantPool,
      alertEnabled: body.alert,
      ...(body.limitCredits !== undefined ? { quantity: body.limitCredits } : {}),
    }

    const summary = await applyEnvironmentOverageLimits({ targets, settings, dryRun: body.dryRun })

    if (!body.dryRun) {
      await auditRun(auditBase, summary, details)
      return NextResponse.json(summary)
    }

    const changeIds = summary.results.filter((r) => r.status === 'preview').map((r) => r.environmentId)
    if (changeIds.length === 0) return NextResponse.json(summary)
    const plan = await issueEnvironmentLimitPlan(planInput(changeIds))
    return NextResponse.json({ ...summary, plan: { ...plan, environmentIds: changeIds } })
  } catch (error) {
    if (!dryRun) await logSensitiveActionFailure({ ...auditBase, error, details })
    if (error instanceof TenantAccessError) {
      return toClientError(error, {
        fallback: TENANT_ACCESS_MESSAGES[error.status] ?? TENANT_ACCESS_MESSAGES[403],
        status: TENANT_ACCESS_MESSAGES[error.status] ? error.status : 403,
        logPrefix: 'PAYG environment limits',
      })
    }
    if (error instanceof EnvironmentScopeError || error instanceof EnvironmentLimitPlanError) {
      return toClientError(error, {
        fallback: error.publicMessage,
        status: error.status,
        logPrefix: 'PAYG environment limits',
      })
    }
    return toClientError(error, {
      fallback: 'Failed to apply environment limits',
      logPrefix: 'PAYG environment limits',
    })
  }
}

/** One audit record per request, listing every attempted environment by outcome. */
async function auditRun(auditBase: AuditBase, summary: ApplyOverageLimitsSummary, details: AuditDetails) {
  const idsWith = (...statuses: string[]) =>
    summary.results.filter((r) => statuses.includes(r.status)).map((r) => r.environmentId)

  const outcomeDetails: AuditDetails = {
    ...details,
    verifiedCount: summary.counts.verified,
    unchangedCount: summary.counts.unchanged,
    skippedCount: summary.counts.skipped,
    mismatchCount: summary.counts.mismatch,
    failedCount: summary.counts.failed,
    verifiedEnvironmentIds: idsWith('verified'),
    unchangedEnvironmentIds: idsWith('unchanged'),
    skippedEnvironmentIds: idsWith('skipped'),
    mismatchEnvironmentIds: idsWith('mismatch'),
    failedEnvironmentIds: idsWith('failed'),
  }

  const attempted = summary.total - summary.counts.skipped - summary.counts.unchanged
  const failedAll = attempted > 0 && summary.counts.failed === attempted

  if (failedAll) {
    await logSensitiveActionFailure({
      ...auditBase,
      error: { statusCode: 207, message: `All ${attempted} environment limit write(s) failed` },
      details: outcomeDetails,
    })
    return
  }
  await logSensitiveActionSuccess({ ...auditBase, details: outcomeDetails })
}
