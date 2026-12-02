import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { UNAUTHORIZED_RESPONSE, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  ADMIN_ACTIVITY_CATEGORY,
  ADMIN_ACTIVITY_RANGES,
  ADMIN_ACTIVITY_RESULTS,
  resolveActivityWindow,
  toAdminActivityEntries,
} from '@/lib/adminActivity'
import { isCosmosConfigured } from '@/lib/cosmos/cosmosClient'
import { queryAuditLogs } from '@/lib/dal/auditLogs'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import { tenantAccessErrorBody } from '@/lib/accessErrors'
import { toStoreUnavailable } from '@/lib/storageHealth/unavailable'
import { storeUnavailableResponse } from '@/lib/storageHealth/unavailableResponse'

/**
 * GET /api/power-platform/admin-activity
 *
 * Pages through the portal's own sensitive-action audit trail for the selected
 * tenant. Requires the `audit.view` permission (portal operator or admin); the
 * audit data layer re-checks tenant authorization before reading storage.
 */

export const runtime = 'nodejs'

const PAGE_SIZE = 50
const NO_STORE = { 'Cache-Control': 'private, no-store' }

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional()

const QuerySchema = z.object({
  range: z.enum(ADMIN_ACTIVITY_RANGES).default('7d'),
  start: z.string().datetime().optional(),
  end: z.string().datetime().optional(),
  incidentTime: z.string().datetime().optional(),
  lookbackHours: z.coerce.number().int().optional(),
  actor: optionalText(320),
  operation: optionalText(200),
  service: optionalText(120),
  result: z.enum(ADMIN_ACTIVITY_RESULTS).optional(),
  targetId: optionalText(500),
  continuationToken: optionalText(8000),
})

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'audit.view')
  if (denied) return denied

  const parsed = QuerySchema.safeParse(
    Object.fromEntries(
      [...new URL(request.url).searchParams.entries()].filter(([, value]) => value !== ''),
    ),
  )
  if (!parsed.success) return json({ error: 'Invalid activity filters.' }, 400)
  const query = parsed.data

  const window = resolveActivityWindow(query)
  if (!window.ok) return json({ error: window.error }, 400)

  if (!isCosmosConfigured()) {
    return json({
      error: 'Audit storage is not configured, so admin activity is not recorded or available.',
      code: 'audit_storage_unavailable',
    }, 503)
  }

  try {
    const result = await queryAuditLogs({
      start: window.start,
      end: window.end,
      category: ADMIN_ACTIVITY_CATEGORY,
      resultStatus: query.result,
      operation: query.operation,
      service: query.service,
      actor: query.actor,
      targetId: query.targetId,
      limit: PAGE_SIZE,
      continuationToken: query.continuationToken,
    })
    if (!result.ok) return json({ error: 'Invalid activity filters.' }, 400)

    return json({
      entries: toAdminActivityEntries(result.items),
      continuationToken: result.continuationToken ?? null,
      stale: 'stale' in result && result.stale === true,
      window: { start: window.start, end: window.end },
    })
  } catch (error) {
    if (error instanceof TenantAccessError) {
      return json(tenantAccessErrorBody(error, 'You do not have access to this tenant\u2019s activity.'), error.status)
    }
    // Cosmos DB is configured but did not answer: say so, instead of a generic failure.
    const unavailable = toStoreUnavailable('audit', error)
    if (unavailable.reason !== 'unexpected_error') return storeUnavailableResponse(unavailable, session)
    return toClientError(error, {
      fallback: 'Failed to load admin activity',
      logPrefix: 'Power Platform Admin Activity',
    })
  }
}
