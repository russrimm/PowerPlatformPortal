import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  COPILOT_CREDITS_ENTITLEMENT_ID,
  MAX_BULK_ALLOCATION_ENVIRONMENTS,
  setCopilotCreditAllocationsBulk,
} from '@/lib/power-platform/copilotCreditAllocations'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'

export const runtime = 'nodejs'

const enforcementRulesSchema = z.object({
  alert: z.boolean(),
  tenantPool: z.boolean(),
}).strict()

const bulkAllocationSchema = z.object({
  environmentIds: z
    // The default environment's ID is `Default-<tenantGuid>`, not a bare GUID;
    // see the single-environment allocations route for details.
    .array(PowerPlatformEnvironmentIdSchema)
    .min(1, 'Select at least one environment')
    .max(
      MAX_BULK_ALLOCATION_ENVIRONMENTS,
      `Select at most ${MAX_BULK_ALLOCATION_ENVIRONMENTS} environments per request`
    )
    .refine((ids) => new Set(ids).size === ids.length, 'environmentIds must not contain duplicates'),
  quantity: z.number().int().min(0).max(1_000_000_000),
  enforcementRules: enforcementRulesSchema,
})

/**
 * POST — apply the same Copilot Credits allocation and enforcement rules to
 * many environments in a single request.
 *
 * `PUT https://api.powerplatform.com/licensing/allocationsV2` has no native
 * multi-environment form, so this route writes each environment individually
 * via `setCopilotCreditAllocationsBulk` and reports every outcome — one
 * environment's failure does not abort the rest of the batch.
 */
export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const body = bulkAllocationSchema.safeParse(await request.json().catch(() => null))
  if (!body.success) {
    return NextResponse.json(
      { error: body.error.issues[0]?.message ?? 'Invalid bulk allocation request' },
      { status: 400 }
    )
  }

  const { environmentIds, quantity, enforcementRules } = body.data

  const auditBase = {
    request,
    session,
    operation: 'power_platform_copilot_credit_allocation_bulk_update',
    service: 'power-platform',
    targetType: 'copilotCreditAllocationBatch',
  } as const
  const details = {
    environmentIds,
    entitlementId: COPILOT_CREDITS_ENTITLEMENT_ID,
    upstreamApi: 'licensing/allocationsV2',
    actorRole: session.user?.role ?? 'viewer',
    quantity,
    tenantPoolEnabled: enforcementRules.tenantPool,
    alertEnabled: enforcementRules.alert,
    requestedCount: environmentIds.length,
  }

  try {
    const results = await setCopilotCreditAllocationsBulk(environmentIds, quantity, enforcementRules)
    const succeeded = results.filter((result) => result.status === 'success').length
    const failed = results.length - succeeded
    const outcomeDetails = { ...details, affectedCount: succeeded, failedCount: failed }

    if (succeeded === 0) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: 207, message: `All ${failed} environment allocation update(s) failed` },
        details: outcomeDetails,
      })
    } else {
      await logSensitiveActionSuccess({ ...auditBase, details: outcomeDetails })
    }

    return NextResponse.json({ results, succeeded, failed })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error, details })
    return toClientError(error, {
      fallback: 'Unable to update Copilot Credit allocations',
      logPrefix: 'Copilot Credit Allocations (bulk)',
    })
  }
}
