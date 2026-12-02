import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { requireCsrf } from '@/lib/api-auth'
import { buildDrilldown } from '@/lib/power-platform/environment-telemetry/service.server'
import { DEFAULT_TIME_RANGE, TIME_RANGE_IDS } from '@/lib/power-platform/environment-telemetry/types'
import { isAppInsightsResourceId, isEnvironmentId } from '@/lib/power-platform/environment-telemetry/validation'

import { NO_STORE, authorizeTelemetryRequest, telemetryErrorResponse } from '../_shared'

/**
 * POST /api/power-platform/environment-telemetry/drilldown
 *
 * Errors and metrics for one environment. The body holds only validated
 * identifiers and a preset time range; every KQL query is built server-side
 * from a fixed catalog, so the browser cannot turn this into a free-form query
 * runner. `resourceId` is an optional explicit pick and is never persisted.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

const BodySchema = z
  .object({
    environmentId: z.string().trim().refine(isEnvironmentId, 'environmentId must be an environment GUID'),
    range: z.enum(TIME_RANGE_IDS).default(DEFAULT_TIME_RANGE),
    resourceId: z
      .string()
      .trim()
      .refine(isAppInsightsResourceId, 'resourceId must be an Application Insights component resource ID')
      .optional(),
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
    return NextResponse.json(await buildDrilldown(guard.session, body), { headers: NO_STORE })
  } catch (error) {
    return telemetryErrorResponse(error, 'Environment Telemetry Drilldown')
  }
}
