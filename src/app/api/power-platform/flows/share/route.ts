/**
 * Power Automate Flow Share (Modify Owners)
 *
 * Shares a cloud flow with additional users/groups via the legacy Power Automate API.
 *
 * API: POST https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple
 *      /environments/{environmentId}/flows/{flowId}/modifyowners
 *      ?api-version=2016-11-01&cascadeoperation=true
 *
 * Body shape (from https://dev.to/wyattdave/the-4-apis-of-the-power-platform-1mm8):
 *   {
 *     "put": [
 *       {
 *         "name": "{entraObjectId}",
 *         "properties": {
 *           "principal": {
 *             "displayName": "{displayName}",
 *             "email": "{email}",
 *             "id": "{entraObjectId}",
 *             "type": "User"        // or "Group"
 *           }
 *         }
 *       }
 *     ],
 *     "delete": [ ... ]              // optional, same shape, to revoke
 *   }
 *
 * @route POST /api/power-platform/flows/share
 */

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerAutomateDelegatedToken } from '@/lib/ppToken'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientError } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { logger } from '@/lib/logger'
import { PowerAutomateShareBodySchema } from '@/lib/schemas/power-platform-writes'

const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true'

interface SharePrincipal {
  id: string
  displayName?: string
  email?: string
  type?: 'User' | 'Group'
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json(
      { error: 'CSRF validation failed', reason: csrf.reason },
      { status: 403 }
    )
  }

  const parsedBody = PowerAutomateShareBodySchema.safeParse(await request.json().catch(() => null))
  if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

  const { environmentId, flowId, add = [], remove = [] } = parsedBody.data

  // Acquire Power Automate delegated token via OBO
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  if (!accessToken) {
    return NextResponse.json(
      { error: 'No access token available', requiresAuth: true },
      { status: 401 }
    )
  }

  let paToken: string
  try {
    paToken = await getPowerAutomateDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })
  } catch (err) {
    return toClientError(err, {
      fallback: 'Failed to acquire Power Automate token. Sign out and sign in again to re-consent.',
      logPrefix: 'Flow Share',
      extra: { requiresAuth: true },
      status: 401,
    })
  }

  const toEntry = (p: SharePrincipal) => ({
    name: p.id,
    properties: {
      principal: {
        displayName: p.displayName ?? undefined,
        email: p.email ?? undefined,
        id: p.id,
        type: p.type ?? 'User',
      },
    },
  })

  const payload: Record<string, unknown> = {}
  if (add.length) payload.put = add.map(toEntry)
  if (remove.length) payload.delete = remove.map(toEntry)

  const url =
    `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/` +
    `${encodeURIComponent(environmentId)}/flows/${encodeURIComponent(flowId)}/modifyowners` +
    `?api-version=2016-11-01&cascadeoperation=true`

  if (enableApiLogging) {
    logger.debug('[Flow Share] POST', url, {
      addCount: add.length,
      removeCount: remove.length,
    })
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${paToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  })

  // Principal object ids are the subject of the access change, so they are
  // recorded by value. displayName and email are caller-supplied free text and
  // are not.
  const auditBase = {
    request,
    session,
    operation: 'power_automate.flow.share',
    service: 'power-platform' as const,
    targetType: 'power_automate_flow',
    targetId: flowId,
  }
  const auditDetails = {
    environmentId,
    addCount: add.length,
    removeCount: remove.length,
    addedPrincipalIds: add.map((p) => p.id),
    removedPrincipalIds: remove.map((p) => p.id),
  }

  if (!res.ok) {
    const text = await res.text()
    let errorMessage = `Power Automate API error ${res.status}`
    try {
      const parsed = JSON.parse(text)
      errorMessage =
        parsed?.error?.message || parsed?.message || parsed?.error || errorMessage
    } catch {
      if (text) errorMessage = text.substring(0, 500)
    }
    console.error('[Flow Share] Upstream error', res.status, errorMessage)
    await logSensitiveActionFailure({
      ...auditBase,
      error: new Error(`Upstream returned ${res.status}`),
      details: { ...auditDetails, upstreamStatus: res.status },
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
