import { NextResponse, type NextRequest } from 'next/server'

import { requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { isCronRequest } from '@/lib/cronAuth'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { runAlerts } from '@/lib/power-platform/alerts.server'
import { getHomeTenantId, listTenants } from '@/lib/tenants/registry'

/**
 * POST /api/power-platform/alerts/run
 *
 * Evaluates alert rules and notifies the configured webhook. Two callers:
 *
 * - **Scheduler** (`PORTAL360_CRON_SECRET`): runs every registered tenant that
 *   has enabled alerts. It uses no Microsoft tokens and no app-only identity; it
 *   reads only portal-owned data (stored drift snapshots, pending human reviews,
 *   admin activity). A tenant that has not enabled alerts is an inert no-op.
 * - **Admin session** (`portal.write`, CSRF): runs the selected tenant now.
 *
 * Notifications contain counts and fixed text only, never user names or the
 * names of portal objects.
 */

export const runtime = 'nodejs'
export const maxDuration = 60

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const MAX_SCHEDULED_TENANTS = 50
const SCHEDULER_ACTOR = 'system:scheduled-alerts'

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

async function scheduledTenantIds(): Promise<string[]> {
  try {
    return (await listTenants()).map(tenant => tenant.tenantId).slice(0, MAX_SCHEDULED_TENANTS)
  } catch (error) {
    console.error('[pp-alerts] tenant list failed, using the home tenant:', error)
    const home = getHomeTenantId()
    return home ? [home] : []
  }
}

export async function POST(request: NextRequest) {
  if (isCronRequest(request)) {
    const results = []
    for (const tenantId of await scheduledTenantIds()) {
      try {
        const summary = await runAlerts({ tenantId, trigger: 'scheduled', actorId: SCHEDULER_ACTOR })
        results.push({ tenantId, status: summary.status, reason: summary.reason, notified: summary.notified })
      } catch (error) {
        console.error('[pp-alerts] scheduled run failed:', error)
        results.push({ tenantId, status: 'failed', reason: 'run_failed', notified: 0 })
      }
    }
    return json({ results })
  }

  const session = await verifyAuth()
  if (!session) {
    return json({ error: 'Unauthorized', message: 'Sign in, or call with a valid PORTAL360_CRON_SECRET.' }, 401)
  }
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  try {
    const { tenantId, userId } = await authorizeTenant('portal.write')
    const summary = await runAlerts({ tenantId, trigger: 'manual', actorId: userId })
    return json({ summary })
  } catch (error) {
    if (error instanceof TenantAccessError) {
      return json({ error: error.status === 401 ? 'Unauthorized' : 'You do not have access to this tenant.' }, error.status)
    }
    return toClientError(error, { fallback: 'Failed to run alerts', logPrefix: 'Power Platform Alerts' })
  }
}

/** GET returns 405 so a misconfigured scheduler with the wrong verb fails loudly. */
export async function GET() {
  return NextResponse.json({ error: 'Use POST' }, { status: 405 })
}
