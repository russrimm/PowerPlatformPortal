import { buildPostureReport } from '@/lib/power-platform/posture.server'

import { handlePostureRequest } from './_shared'

/**
 * GET /api/power-platform/posture
 *
 * All tenant checks in one response, for callers that want the whole picture. Each
 * signal is loaded independently, so one unavailable source reports its own status
 * instead of failing the response, but the response waits for the slowest. The home
 * page uses GET /api/power-platform/posture/[signal] so each check shows as it
 * arrives. Drift comes from the latest stored snapshot and never triggers a live
 * collection.
 */

export const runtime = 'nodejs'
export const maxDuration = 30

export async function GET() {
  return handlePostureRequest(context => buildPostureReport(context))
}
