import { NextResponse, type NextRequest } from 'next/server'

import { UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { sendTestAlert } from '@/lib/power-platform/alerts.server'

/**
 * POST /api/power-platform/alerts/test
 *
 * Sends a test notification to the configured webhook so an admin can confirm
 * delivery before relying on it. Rate limited per tenant to avoid flooding the
 * destination channel.
 */

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const COOLDOWN_MS = 30_000
const MAX_TRACKED_TENANTS = 200
const lastSent = new Map<string, number>()

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } })
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  try {
    const { tenantId, userId } = await authorizeTenant('portal.write')

    const wait = COOLDOWN_MS - (Date.now() - (lastSent.get(tenantId) ?? 0))
    if (wait > 0) {
      return json(
        { error: 'A test notification was just sent. Wait a few seconds and try again.' },
        429,
        { 'Retry-After': String(Math.ceil(wait / 1000)) },
      )
    }
    if (lastSent.size >= MAX_TRACKED_TENANTS) lastSent.clear()
    lastSent.set(tenantId, Date.now())

    const result = await sendTestAlert(tenantId, userId)
    if (!result.ok) {
      return json({ error: result.reason }, result.code === 'channel_not_configured' ? 409 : 502)
    }
    return json({ sent: true })
  } catch (error) {
    if (error instanceof TenantAccessError) {
      return json({ error: error.status === 401 ? 'Unauthorized' : 'You do not have access to this tenant.' }, error.status)
    }
    return toClientError(error, { fallback: 'Failed to send the test notification', logPrefix: 'Power Platform Alerts' })
  }
}
