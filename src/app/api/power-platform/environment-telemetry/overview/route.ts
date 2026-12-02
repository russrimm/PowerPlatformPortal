import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { isRefreshRequest } from '@/lib/cache'
import { buildOverview } from '@/lib/power-platform/environment-telemetry/service.server'
import { DEFAULT_TIME_RANGE, TIME_RANGE_IDS } from '@/lib/power-platform/environment-telemetry/types'

import { NO_STORE, authorizeTelemetryRequest, telemetryErrorResponse } from '../_shared'

/**
 * GET /api/power-platform/environment-telemetry/overview?range=24h|7d|30d
 *
 * One row per environment: where it exports telemetry, and a health summary
 * read from that Application Insights resource with the caller's own token.
 * Read-only; `?refresh=true` bypasses the five-minute per-user cache.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

const QuerySchema = z.object({ range: z.enum(TIME_RANGE_IDS).default(DEFAULT_TIME_RANGE) })

export async function GET(request: NextRequest) {
  const guard = await authorizeTelemetryRequest()
  if ('response' in guard) return guard.response

  const parsed = QuerySchema.safeParse({
    range: new URL(request.url).searchParams.get('range') ?? undefined,
  })
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400, headers: NO_STORE })
  }

  try {
    const payload = await buildOverview(guard.session, parsed.data.range, isRefreshRequest(request))
    return NextResponse.json(payload, { headers: NO_STORE })
  } catch (error) {
    return telemetryErrorResponse(error, 'Environment Telemetry Overview')
  }
}
