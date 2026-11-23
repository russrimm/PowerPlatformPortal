import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { updateAgentCreditThreshold } from '@/lib/power-platform/copilotCreditGovernance'
import {
  PowerPlatformEnvironmentIdSchema,
  PowerPlatformResourceIdSchema,
} from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'

// Neither identifier is a bare GUID in practice: the default environment's ID
// is `Default-<tenantGuid>`, and a Copilot Credits resource can carry a
// friendly name such as `Copilot Agent`. A GUID check rejected both, so use the
// shared schemas.
const paramsSchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  resourceId: PowerPlatformResourceIdSchema,
})
const thresholdSchema = z.object({
  limit: z.number().int().min(0).max(1_000_000_000),
  notificationThreshold: z.number().int().min(1).max(100),
  notifyIfOverCapacity: z.boolean(),
  stopIfOverCapacity: z.boolean(),
})

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ environmentId: string; resourceId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const parsedParams = paramsSchema.safeParse(await params)
  if (!parsedParams.success) return NextResponse.json({ error: 'Invalid environment or agent resource ID' }, { status: 400 })
  const body = thresholdSchema.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: 'Invalid agent threshold configuration' }, { status: 400 })

  const auditBase = {
    request,
    session,
    operation: 'power_platform_copilot_agent_threshold_update',
    service: 'power-platform',
    targetType: 'copilotStudioAgent',
    targetId: parsedParams.data.resourceId,
  } as const
  const details = {
    environmentId: parsedParams.data.environmentId,
    resourceId: parsedParams.data.resourceId,
    upstreamApi: 'licensing/resource-threshold',
    actorRole: session.user?.role ?? 'viewer',
    changedFields: ['limit', 'notificationThreshold', 'notifyIfOverCapacity', 'stopIfOverCapacity'],
  }

  try {
    const threshold = await updateAgentCreditThreshold(
      parsedParams.data.environmentId,
      parsedParams.data.resourceId,
      body.data
    )
    await logSensitiveActionSuccess({ ...auditBase, details })
    return NextResponse.json(threshold)
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error, details })
    return toClientError(error, {
      fallback: 'Unable to update agent credit threshold',
      logPrefix: 'Copilot Agent Threshold',
    })
  }
}
