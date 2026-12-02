import { NextResponse } from 'next/server'

import { listDestinationOptions } from '@/lib/power-platform/environment-telemetry/service.server'

import { NO_STORE, authorizeTelemetryRequest, telemetryErrorResponse } from '../_shared'

/**
 * GET /api/power-platform/environment-telemetry/destinations
 *
 * Application Insights components the signed-in user can see through Azure
 * Resource Graph, for the explicit "choose a resource" fallback. Nothing chosen
 * is stored; the pick travels with each drilldown request only.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET() {
  const guard = await authorizeTelemetryRequest()
  if ('response' in guard) return guard.response

  try {
    return NextResponse.json(await listDestinationOptions(), { headers: NO_STORE })
  } catch (error) {
    return telemetryErrorResponse(error, 'Environment Telemetry Destinations')
  }
}
