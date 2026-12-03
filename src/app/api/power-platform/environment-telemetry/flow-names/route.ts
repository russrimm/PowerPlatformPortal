import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { requireCsrf } from '@/lib/api-auth'
import { buildFlowNames } from '@/lib/power-platform/environment-telemetry/flow-names.server'
import { MAX_FLOW_NAME_LOOKUPS } from '@/lib/power-platform/environment-telemetry/types'
import { isEnvironmentId, isGuid } from '@/lib/power-platform/environment-telemetry/validation'

import { NO_STORE, authorizeTelemetryRequest, telemetryErrorResponse } from '../_shared'

/**
 * POST /api/power-platform/environment-telemetry/flow-names
 *
 * Display names for the cloud flow IDs one drilldown shows. The body holds only
 * an environment ID and up to a fixed number of flow GUIDs; each is looked up in
 * Power Automate with the caller's own token. This is a separate request so the
 * telemetry never waits on it, and a lookup failure is a per-flow status in a
 * 200 response rather than an error. Nothing is stored beyond a short per-user cache.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const BodySchema = z
  .object({
    environmentId: z.string().trim().refine(isEnvironmentId, 'environmentId must be an environment GUID'),
    flowIds: z
      .array(z.string().trim().refine(isGuid, 'flowIds must be flow GUIDs'))
      .min(1)
      .max(MAX_FLOW_NAME_LOOKUPS),
  })
  .strict()

export async function POST(request: NextRequest) {
  const guard = await authorizeTelemetryRequest({ beforeAuthorization: () => requireCsrf(request) })
  if ('response' in guard) return guard.response

  let body: z.infer<typeof BodySchema>
  try {
    const parsed = BodySchema.safeParse(await request.json())
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400, headers: NO_STORE })
    }
    body = parsed.data
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE })
  }

  try {
    return NextResponse.json(await buildFlowNames(guard.session, body), { headers: NO_STORE })
  } catch (error) {
    return telemetryErrorResponse(error, 'Environment Telemetry Flow Names')
  }
}
