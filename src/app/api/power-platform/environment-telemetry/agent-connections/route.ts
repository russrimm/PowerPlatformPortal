import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { requireCsrf } from '@/lib/api-auth'
import { buildAgentConnections } from '@/lib/power-platform/environment-telemetry/agent-connections.server'
import { isEnvironmentId } from '@/lib/power-platform/environment-telemetry/validation'

import { NO_STORE, authorizeTelemetryRequest, telemetryErrorResponse } from '../_shared'

/**
 * POST /api/power-platform/environment-telemetry/agent-connections
 *
 * Which Copilot Studio agents in one environment report to which Application
 * Insights component through their own connection string. Read-only. The
 * connection string and instrumentation key are parsed on the server and never
 * returned or logged; the response carries a resource name and ARM ID only.
 * The agent setting comes from an undocumented Copilot Studio endpoint, so the
 * payload labels each source's confidence. Nothing is stored beyond a short
 * per-user cache of the (non-secret) result.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

const BodySchema = z
  .object({
    environmentId: z.string().trim().refine(isEnvironmentId, 'environmentId must be an environment GUID'),
    refresh: z.boolean().optional(),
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
    return NextResponse.json(await buildAgentConnections(guard.session, body), { headers: NO_STORE })
  } catch (error) {
    return telemetryErrorResponse(error, 'Environment Telemetry Agent Connections')
  }
}
