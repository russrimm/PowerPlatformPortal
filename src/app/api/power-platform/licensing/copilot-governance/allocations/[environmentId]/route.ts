import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  COPILOT_CREDITS_ENTITLEMENT_ID,
  describeLicensingFailure,
  getCopilotCreditAllocation,
  PowerPlatformLicensingError,
  setCopilotCreditAllocation,
} from '@/lib/power-platform/copilotCreditAllocations'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'

export const runtime = 'nodejs'

// The default environment's ID is `Default-<tenantGuid>`, not a bare GUID, so a
// GUID-shaped check rejected the one environment every tenant has. Use the
// shared Power Platform environment ID schema; it still excludes the quote and
// separator characters this value would need to escape an OData filter literal
// or a URL path segment downstream.
const environmentIdSchema = PowerPlatformEnvironmentIdSchema

const enforcementRulesSchema = z.object({
  alert: z.boolean(),
  tenantPool: z.boolean(),
}).strict()

const allocationSchema = z.object({
  quantity: z.number().int().min(0).max(1_000_000_000),
  enforcementRules: enforcementRulesSchema,
})

/**
 * GET — read the environment's Copilot Credits allocation, remaining tenant
 * availability, and enforcement rules.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ environmentId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const parsedParams = environmentIdSchema.safeParse((await params).environmentId)
  if (!parsedParams.success) {
    return NextResponse.json({ error: 'Invalid environment ID' }, { status: 400 })
  }

  try {
    return NextResponse.json(await getCopilotCreditAllocation(parsedParams.data))
  } catch (error) {
    return toClientError(error, {
      fallback: 'Unable to retrieve Copilot Credit allocation',
      logPrefix: 'Copilot Credit Allocations',
    })
  }
}

/**
 * PUT — set the environment's Copilot Credits allocation. Mirrors
 * `PUT https://api.powerplatform.com/licensing/allocationsV2`, which replaces
 * the entitlement's allocation and the TenantPool and Alert rules.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ environmentId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const parsedParams = environmentIdSchema.safeParse((await params).environmentId)
  if (!parsedParams.success) {
    return NextResponse.json({ error: 'Invalid environment ID' }, { status: 400 })
  }

  const body = allocationSchema.safeParse(await request.json().catch(() => null))
  if (!body.success) {
    return NextResponse.json({ error: 'Invalid allocation configuration' }, { status: 400 })
  }

  const auditBase = {
    request,
    session,
    operation: 'power_platform_copilot_credit_allocation_update',
    service: 'power-platform',
    targetType: 'copilotCreditAllocation',
    targetId: parsedParams.data,
  } as const
  const details = {
    environmentId: parsedParams.data,
    entitlementId: COPILOT_CREDITS_ENTITLEMENT_ID,
    upstreamApi: 'licensing/allocationsV2',
    actorRole: session.user?.role ?? 'viewer',
    quantity: body.data.quantity,
    // Recorded as individual booleans, not the `enforcementRules` object:
    // sanitizeAuditDetails only preserves scalars and arrays of scalars, so an
    // object value is silently dropped before it reaches the audit log.
    tenantPoolEnabled: body.data.enforcementRules.tenantPool,
    alertEnabled: body.data.enforcementRules.alert,
  }

  try {
    const allocation = await setCopilotCreditAllocation(
      parsedParams.data,
      body.data.quantity,
      body.data.enforcementRules
    )
    await logSensitiveActionSuccess({
      ...auditBase,
      details: allocation.readBackFailed ? { ...details, readBackFailed: true } : details,
    })
    return NextResponse.json(allocation)
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error, details })
    return toClientError(error, {
      fallback: error instanceof PowerPlatformLicensingError
        ? describeLicensingFailure(error)
        : 'Unable to update Copilot Credit allocation',
      logPrefix: 'Copilot Credit Allocations',
    })
  }
}
