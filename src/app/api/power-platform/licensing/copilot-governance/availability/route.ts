import { NextRequest, NextResponse } from 'next/server'

import { UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  COPILOT_CREDITS_ENTITLEMENT_ID,
  getCopilotCreditAvailability,
} from '@/lib/power-platform/copilotCreditAllocations'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'

export const runtime = 'nodejs'

// The default environment's ID is `Default-<tenantGuid>`, not a bare GUID; see
// the allocations route for details.
const environmentIdSchema = PowerPlatformEnvironmentIdSchema.optional()

/**
 * GET /api/power-platform/licensing/copilot-governance/availability
 *
 * Copilot Credits still available to allocate. Tenant-wide by default, or
 * scoped to one environment with `?environmentId=`.
 *
 * Mirrors `GET https://api.powerplatform.com/licensing/allocationsV2/availability`.
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const rawEnvironmentId = new URL(request.url).searchParams.get('environmentId')
  const parsed = environmentIdSchema.safeParse(rawEnvironmentId ?? undefined)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid environment ID' }, { status: 400 })
  }

  try {
    const entitlements = await getCopilotCreditAvailability(parsed.data)
    const copilotCredits = entitlements.find(
      (entitlement) => entitlement.entitlementId === COPILOT_CREDITS_ENTITLEMENT_ID
    )

    return NextResponse.json({
      environmentId: parsed.data ?? null,
      entitlementId: COPILOT_CREDITS_ENTITLEMENT_ID,
      availableQuantity: copilotCredits?.availableQuantity ?? null,
      unit: copilotCredits?.unit ?? null,
      entitlements,
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Unable to retrieve Copilot Credit availability',
      logPrefix: 'Copilot Credit Availability',
    })
  }
}
