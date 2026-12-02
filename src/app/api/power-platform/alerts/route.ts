import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { tenantAccessErrorBody } from '@/lib/accessErrors'
import {
  ALERT_LEVELS,
  MAX_REMINDER_HOURS,
  MIN_REMINDER_HOURS,
  normalizeAlertConfig,
} from '@/lib/power-platform/alerts'
import {
  getAlertConfig,
  previewAlerts,
  readAlertConfig,
  readAlertState,
  resolveAlertChannel,
  saveAlertConfig,
} from '@/lib/power-platform/alerts.server'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { isStoreUnavailableError, toStoreUnavailable } from '@/lib/storageHealth/unavailable'
import { storeUnavailableResponse } from '@/lib/storageHealth/unavailableResponse'

/**
 * Alert settings and status for the selected tenant.
 *
 *   GET — settings, delivery channel, last run, and what would be raised now
 *         (`audit.view`, because the preview reflects admin activity counts).
 *   PUT — enable or tune alerts (`portal.write`, CSRF, audited).
 *
 * The webhook destination is deployment configuration. It is never accepted
 * from a request, and only its host is ever returned.
 */

export const runtime = 'nodejs'
export const maxDuration = 30

const NO_STORE = { 'Cache-Control': 'private, no-store' }

const SettingsSchema = z.object({
  enabled: z.boolean(),
  minLevel: z.enum(ALERT_LEVELS as [string, ...string[]]),
  reminderHours: z.number().int().min(MIN_REMINDER_HOURS).max(MAX_REMINDER_HOURS),
})

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function accessError(error: unknown) {
  if (!(error instanceof TenantAccessError)) return null
  return json(tenantAccessErrorBody(error, 'You do not have access to this tenant.'), error.status)
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'audit.view')
  if (denied) return denied

  try {
    const { tenantId } = await authorizeTenant('audit.view')
    // Strict reads: an unreadable store must not render as "alerts are off".
    const config = await readAlertConfig(tenantId)
    const [{ state }, preview] = await Promise.all([
      readAlertState(tenantId).catch((error: unknown) => {
        throw toStoreUnavailable('governance-data', error)
      }),
      previewAlerts(tenantId, config),
    ])
    const channel = resolveAlertChannel()

    return json({
      config,
      channel: channel.configured
        ? { configured: true, host: channel.host, format: channel.format }
        : { configured: false, reason: channel.reason },
      scheduler: { secretConfigured: Boolean(process.env.PORTAL360_CRON_SECRET?.trim()) },
      lastRun: state.lastRun,
      active: Object.entries(state.entries).map(([id, entry]) => ({ id, ...entry })),
      preview: {
        items: preview.decisions.map(({ item, kind }) => ({
          id: item.id, level: item.level, message: item.message, href: item.href, kind,
        })),
        unreadSources: preview.unreadSources,
      },
    })
  } catch (error) {
    if (isStoreUnavailableError(error)) return storeUnavailableResponse(error, session)
    return accessError(error) ?? toClientError(error, {
      fallback: 'Failed to load alert settings',
      logPrefix: 'Power Platform Alerts',
    })
  }
}

export async function PUT(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const parsed = SettingsSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return json({ error: `Choose a severity and a reminder interval of ${MIN_REMINDER_HOURS} to ${MAX_REMINDER_HOURS} hours.` }, 400)
  }

  const auditBase = {
    request, session, operation: 'powerplatform.alerts.configure', service: 'power-platform' as const,
    targetType: 'alert_settings',
  }
  let tenantId: string | undefined
  try {
    const context = await authorizeTenant('portal.write')
    tenantId = context.tenantId
    const previous = await getAlertConfig(tenantId)
    const next = normalizeAlertConfig({
      ...parsed.data,
      updatedAt: new Date().toISOString(),
      updatedBy: session.user?.email ?? null,
    })
    await saveAlertConfig(tenantId, next)

    const changedFields = (['enabled', 'minLevel', 'reminderHours'] as const)
      .filter(field => previous[field] !== next[field])
    await logSensitiveActionSuccess({
      ...auditBase, tenantId, targetId: tenantId,
      details: { enabled: next.enabled, changedFields },
    })
    return json({ config: next })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, tenantId, error })
    return accessError(error) ?? toClientError(error, {
      fallback: 'Failed to save alert settings',
      logPrefix: 'Power Platform Alerts',
    })
  }
}
