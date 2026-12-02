import { NextResponse, type NextRequest } from 'next/server'

import { UNAUTHORIZED_RESPONSE, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { captureDriftSnapshot } from '@/lib/power-platform/drift/collectors'
import { buildDriftReport } from '@/lib/power-platform/drift/engine'
import {
  getDriftBaselineOrThrow,
  listDriftSnapshotsOrThrow,
  recordDriftSnapshot,
  resolveDriftTenantId,
} from '@/lib/power-platform/drift/store'
import { isStoreUnavailableError } from '@/lib/storageHealth/unavailable'
import { storeUnavailableResponse } from '@/lib/storageHealth/unavailableResponse'

/**
 * GET /api/power-platform/tenant-drift
 *
 * Collects a live snapshot of every drift signal, diffs it against the approved
 * baseline, and returns the report.
 *
 * All upstream reads use delegated (on-behalf-of) tokens, so the result is
 * scoped to what the signed-in admin is entitled to see.
 *
 * The baseline and history are read first, and an unreadable store answers 503
 * `storage_unavailable`. It is never reported as "no baseline": that would tell
 * an admin nothing is being compared when the comparison data is simply
 * unreachable.
 */

export const runtime = 'nodejs'
// Fan-out across environments plus a Cost Management query needs more headroom
// than the platform default.
export const maxDuration = 120

export async function GET(request: NextRequest) {
  // Verify authentication FIRST — before any upstream call or business logic.
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const { searchParams } = new URL(request.url)
    // `persist=false` lets the UI refresh the view without appending to history.
    const persist = searchParams.get('persist') !== 'false'

    const tenantId = await resolveDriftTenantId()
    // Read the baseline and history *before* capturing and persisting, so the
    // current capture is not counted as its own prior observation and an outage
    // fails fast instead of after a minute of live collection.
    const baseline = await getDriftBaselineOrThrow(tenantId)
    const history = await listDriftSnapshotsOrThrow(tenantId, 50)
    const snapshot = await captureDriftSnapshot(tenantId)

    if (persist) {
      // Best-effort: history is useful but must never fail the report.
      await recordDriftSnapshot(snapshot)
    }

    return NextResponse.json(buildDriftReport(snapshot, baseline, history))
  } catch (error) {
    if (isStoreUnavailableError(error)) return storeUnavailableResponse(error, session)
    return toClientError(error, {
      fallback: 'Failed to build the tenant drift report',
      logPrefix: 'Power Platform Tenant Drift',
    })
  }
}
