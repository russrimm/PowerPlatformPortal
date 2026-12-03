/**
 * Power Apps Share (Modify Permissions)
 *
 * Shares a canvas app with users/groups via the environment-scoped Power Platform API.
 *
 * API: POST https://{envApiHost}/powerapps/apps/{appName}/modifyPermissions
 *      ?api-version=1&$expand=properties.permissions&$filter=minimumAppPermission eq 'CanEdit'
 *
 * Where envApiHost is built from the environment GUID:
 *   "00000000-0000-0000-0000-0000000000ab" →
 *   "000000000000000000000000000000.ab.environment.api.powerplatform.com"
 *
 * Body shape (from https://dev.to/wyattdave/the-4-apis-of-the-power-platform-1mm8):
 *   {
 *     "put": [
 *       {
 *         "properties": {
 *           "roleName": "CanView" | "CanEdit" | "CanShare",
 *           "principal": {
 *             "email":    "{email}",
 *             "id":       "{entraObjectId}",
 *             "type":     "User" | "Group" | "Tenant",
 *             "tenantId": "{tenantId}"
 *           },
 *           "NotifyShareTargetOption": "Notify" | "DoNotNotify"
 *         }
 *       }
 *     ],
 *     "delete": [ ... ],
 *     "emailCustomizations": {}
 *   }
 *
 * @route POST /api/power-platform/apps/share
 */

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { buildEnvApiHost } from '@/lib/power-platform/env-host'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientError } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { logger } from '@/lib/logger'
import { PowerAppsShareBodySchema } from '@/lib/schemas/power-platform-writes'

// Principal identifiers are recorded so the trail answers "who was granted
// access", but the list is client-supplied and unbounded, so it is capped.
const MAX_RECORDED_PRINCIPALS = 50

const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true'

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  // Granting CanShare lets the grantee re-share the app onward, so this is a
  // privilege grant and not a read-tier operation.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json(
      { error: 'CSRF validation failed', reason: csrf.reason },
      { status: 403 }
    )
  }

  const parsedBody = PowerAppsShareBodySchema.safeParse(await request.json().catch(() => null))
  if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

  const { environmentId, appName, add = [], remove = [], notify = false } = parsedBody.data

  let envApiHost: string
  try {
    envApiHost = buildEnvApiHost(environmentId)
  } catch (e) {
    return toClientError(e, { fallback: 'Invalid environmentId', status: 400, logPrefix: 'App Share' })
  }

  const auditBase = {
    request,
    session,
    operation: 'power_apps_app_share',
    service: 'power-platform',
    targetType: 'powerApp',
    targetId: appName,
  } as const
  const auditDetails = {
    appName,
    environmentId,
    addedCount: add.length,
    removedCount: remove.length,
    // The permission level is the security decision: CanShare confers onward
    // re-sharing, CanEdit confers modification.
    roleNames: [...new Set(add.map((p) => p.roleName ?? 'CanView'))],
    principalIds: [...add, ...remove]
      .slice(0, MAX_RECORDED_PRINCIPALS)
      .map((p) => p.id),
  }

  // Tenant id from server config; not from client input
  const tenantId = session.user?.tenantId

  // Acquire Power Platform delegated token via OBO
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  if (!accessToken) {
    return NextResponse.json(
      { error: 'No access token available', requiresAuth: true },
      { status: 401 }
    )
  }

  let ppToken: string
  try {
    ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })
  } catch (err) {
    await logSensitiveActionFailure({ ...auditBase, error: err, details: auditDetails })
    return toClientError(err, {
      fallback: 'Failed to acquire Power Platform token. Sign out and sign in again to re-consent.',
      logPrefix: 'App Share',
      extra: { requiresAuth: true },
      status: 401,
    })
  }

  const notifyOpt = notify ? 'Notify' : 'DoNotNotify'

  const putEntries = add.map((p) => ({
    properties: {
      roleName: p.roleName ?? 'CanView',
      principal: {
        email: p.email ?? undefined,
        id: p.id,
        type: p.type ?? 'User',
        tenantId: p.tenantId ?? tenantId ?? undefined,
      },
      NotifyShareTargetOption: notifyOpt,
    },
  }))

  const deleteEntries = remove.map((p) => ({
    properties: {
      principal: {
        email: p.email ?? undefined,
        id: p.id,
        type: p.type ?? 'User',
        tenantId: p.tenantId ?? tenantId ?? undefined,
      },
    },
  }))

  const payload = {
    put: putEntries,
    delete: deleteEntries,
    emailCustomizations: {},
  }

  const url =
    `https://${envApiHost}/powerapps/apps/${encodeURIComponent(appName)}/modifyPermissions` +
    `?api-version=1&$expand=properties.permissions` +
    `&$filter=${encodeURIComponent("minimumAppPermission eq 'CanEdit'")}`

  if (enableApiLogging) {
    logger.debug('[App Share] POST', url, {
      addCount: add.length,
      removeCount: remove.length,
      notify,
    })
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ppToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  })

  if (!res.ok) {
    const text = await res.text()
    let errorMessage = `Power Apps API error ${res.status}`
    try {
      const parsed = JSON.parse(text)
      errorMessage =
        parsed?.error?.message || parsed?.message || parsed?.error || errorMessage
    } catch {
      if (text) errorMessage = text.substring(0, 500)
    }
    console.error('[App Share] Upstream error', res.status, errorMessage)
    // The upstream reports a rejected grant as a status code, not a throw.
    await logSensitiveActionFailure({
      ...auditBase,
      error: { statusCode: res.status, message: errorMessage.substring(0, 200) },
      details: auditDetails,
    })
    return NextResponse.json(
      { error: errorMessage, status: res.status },
      { status: res.status === 401 || res.status === 403 ? res.status : 500 }
    )
  }

  let data: unknown = null
  try {
    data = await res.json()
  } catch {
    data = null
  }

  await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

  return NextResponse.json({
    success: true,
    added: add.length,
    removed: remove.length,
    response: data,
  })
}
