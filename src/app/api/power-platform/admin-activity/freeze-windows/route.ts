import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { freezeWindowState } from '@/lib/adminActivity'
import {
  declareChangeFreezeWindow,
  listChangeFreezeWindows,
  removeChangeFreezeWindow,
} from '@/lib/changeFreeze'
import { isCosmosConfigured } from '@/lib/cosmos/cosmosClient'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { ChangeFreezeWindowInputSchema } from '@/lib/schemas/change-timeline'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'

/**
 * Change-freeze windows for the selected tenant.
 *
 *   GET    — list windows (`audit.view`).
 *   POST   — declare a window (`portal.write`, CSRF, audited).
 *   DELETE — remove a declared window by `?id=` (`portal.write`, CSRF, audited).
 *
 * Windows do not block writes. An action taken inside one is recorded with a
 * change-freeze override marker in the admin activity trail.
 */

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const AUDIT_BASE = { service: 'power-platform' as const, targetType: 'change_freeze_window' }
const IdSchema = z.string().trim().min(1).max(100)

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function accessError(error: unknown) {
  if (!(error instanceof TenantAccessError)) return null
  return json({ error: error.status === 401 ? 'Unauthorized' : 'You do not have access to this tenant.' }, error.status)
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'audit.view')
  if (denied) return denied

  try {
    const now = new Date()
    const windows = (await listChangeFreezeWindows()).map(window => ({
      ...window,
      state: freezeWindowState(window, now),
    }))
    return json({ windows, persistent: isCosmosConfigured() })
  } catch (error) {
    return accessError(error) ?? toClientError(error, {
      fallback: 'Failed to load change freeze windows',
      logPrefix: 'Power Platform Change Freeze',
    })
  }
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const parsed = ChangeFreezeWindowInputSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return json({ error: 'Enter a name and a start and end time, with the end after the start.' }, 400)
  }

  const auditBase = { request, session, operation: 'powerplatform.changeFreeze.declare', ...AUDIT_BASE }
  let tenantId: string | undefined
  try {
    // Authorize once and reuse it, so the change and its audit record land in
    // the same tenant. Without an explicit tenant the audit falls back to the
    // signed-in user's home tenant.
    const context = await authorizeTenant('portal.write')
    tenantId = context.tenantId
    const window = await declareChangeFreezeWindow(parsed.data, context)
    await logSensitiveActionSuccess({
      ...auditBase,
      tenantId,
      targetId: window.id,
      details: { windowStart: window.start, windowEnd: window.end },
    })
    return json({ window: { ...window, state: freezeWindowState(window) } }, 201)
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, tenantId, error })
    return accessError(error) ?? toClientError(error, {
      fallback: 'Failed to declare the change freeze window',
      logPrefix: 'Power Platform Change Freeze',
    })
  }
}

export async function DELETE(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const id = IdSchema.safeParse(new URL(request.url).searchParams.get('id'))
  if (!id.success) return json({ error: 'A window ID is required.' }, 400)

  const auditBase = {
    request, session, operation: 'powerplatform.changeFreeze.remove', targetId: id.data, ...AUDIT_BASE,
  }
  let tenantId: string | undefined
  try {
    const context = await authorizeTenant('portal.write')
    tenantId = context.tenantId
    const outcome = await removeChangeFreezeWindow(id.data, context)
    if (outcome === 'not-found') return json({ error: 'That change freeze window no longer exists.' }, 404)
    if (outcome === 'configured') {
      return json({ error: 'This window comes from portal configuration and cannot be removed here.' }, 409)
    }
    await logSensitiveActionSuccess({ ...auditBase, tenantId })
    return json({ removed: true })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, tenantId, error })
    return accessError(error) ?? toClientError(error, {
      fallback: 'Failed to remove the change freeze window',
      logPrefix: 'Power Platform Change Freeze',
    })
  }
}
