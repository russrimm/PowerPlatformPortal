import type { NextRequest } from 'next/server'
// Purge oldest pre-2026 flowlog endpoint
// POST /api/power-platform/dataverse/flowlogs/purge-old?instanceUrl=...
//
// Behavior (equivalent to SQL: DELETE TOP 1 WHERE createdon < '2026-01-01'; COMMIT TRANSACTION)
// 1. Find the single oldest flowlog where createdon < 2026-01-01T00:00:00.000Z
// 2. Delete it via DELETE /flowlogs(id)
// 3. Return the remaining count of records still matching createdon < 2026-01-01T00:00:00.000Z

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientErrorResponse } from '@/lib/api-errors'

// Records created strictly before this date are eligible for purge.
const CUTOFF_ISO = '2026-01-01T00:00:00.000Z'

async function getRemainingCount(
  baseUrl: string,
  headers: Record<string, string>
): Promise<number | null> {
  try {
    // Dataverse may reject $top=0; use $top=1 and still read @odata.count.
    const countUrl =
      `${baseUrl}/flowlogs?$count=true&$top=1` +
      `&$filter=${encodeURIComponent(`createdon lt ${CUTOFF_ISO}`)}`
    const res = await fetch(countUrl, { headers })
    if (!res.ok) return null
    const json = await res.json().catch(() => ({}))
    const count = json['@odata.count']
    return typeof count === 'number' ? count : null
  } catch {
    return null
  }
}

export async function POST(req: NextRequest) {
  // Verify authentication before any business logic
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  // Deleting log records is an anti-forensic act, so it is not read-tier.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const auditBase = {
    request: req,
    session,
    operation: 'dataverse_flowlog_purge',
    service: 'power-platform',
    targetType: 'dataverseFlowLog',
  } as const

  try {
    const { searchParams } = new URL(req.url)
    const instanceUrl = searchParams.get('instanceUrl')

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
    }

    const normalizedUrl = instanceUrl.replace(/\/$/, '')
    const token = await getDataverseTokenForUser(normalizedUrl)
    const baseUrl = `${normalizedUrl}/api/data/v9.2`

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    }

    // Step 1 — Find the oldest record matching createdon < CUTOFF_ISO
    const findUrl =
      `${baseUrl}/flowlogs` +
      `?$select=flowlogid,createdon` +
      `&$filter=${encodeURIComponent(`createdon lt ${CUTOFF_ISO}`)}` +
      `&$orderby=createdon asc` +
      `&$top=1`

    const findRes = await fetch(findUrl, { headers })
    if (!findRes.ok) {
      const errText = await findRes.text()
      return Response.json(
        { error: `Failed to query flowlogs: ${errText}` },
        { status: findRes.status }
      )
    }

    const findJson = await findRes.json()
    const candidates = Array.isArray(findJson?.value) ? findJson.value : []

    if (candidates.length === 0) {
      // Nothing left to purge — return remaining count (should be 0)
      const remaining = await getRemainingCount(baseUrl, headers)
      return Response.json({
        deleted: 0,
        remaining: remaining ?? 0,
        deletedId: null,
        message: 'No records found with createdon before 2026-01-01',
      })
    }

    const targetId: string = candidates[0].flowlogid

    // Step 2 — Delete the record (DELETE TOP 1 equivalent + implicit COMMIT)
    const deleteRes = await fetch(`${baseUrl}/flowlogs(${targetId})`, {
      method: 'DELETE',
      headers,
    })

    if (deleteRes.status !== 204 && deleteRes.status !== 200) {
      const errText = await deleteRes.text()
      // Dataverse reports a rejected delete as a status code, not a throw.
      await logSensitiveActionFailure({
        ...auditBase,
        targetId,
        error: { statusCode: deleteRes.status, message: errText.substring(0, 200) },
        details: { deletedId: targetId },
      })
      return Response.json(
        { error: `Delete failed (HTTP ${deleteRes.status}): ${errText}` },
        { status: deleteRes.status }
      )
    }

    // Step 3 — Return count of records still matching the predicate
    const remaining = await getRemainingCount(baseUrl, headers)

    // Each call destroys exactly one record, so a purge run is a sequence of
    // these; `remainingCount` is what lets a reader reconstruct the run.
    await logSensitiveActionSuccess({
      ...auditBase,
      targetId,
      details: { deletedId: targetId, affectedCount: 1, remainingCount: remaining },
    })

    return Response.json({
      deleted: 1,
      remaining,
      deletedId: targetId,
    })
  } catch (e) {
    await logSensitiveActionFailure({ ...auditBase, error: e })
    return toClientErrorResponse(e, {
      fallback: 'Failed to purge old flowlogs',
      logPrefix: '[purge-old] Unexpected error',
    })
  }
}
