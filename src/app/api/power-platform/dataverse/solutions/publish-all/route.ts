import type { NextRequest } from 'next/server'
import { reauthRequiredResponse, requireCsrf, requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { DataversePublishAllSchema } from '@/lib/schemas/dataverseSolutions'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/publish-all
 *
 * Publishes all pending customizations in the environment via PublishAllXml.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse
  const csrfResponse = requireCsrf(req)
  if (csrfResponse) return csrfResponse

  try {
    const parsed = DataversePublishAllSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return Response.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
    }
    const { instanceUrl } = parsed.data

    const access_token = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')

    const auditBase = {
      request: req,
      session,
      operation: 'dataverse.solution.publish_all',
      service: 'power-platform' as const,
      targetType: 'solution',
    }
    const auditDetails = { instanceHost: new URL(instanceUrl).hostname }

    const publishRes = await fetch(`${base}/api/data/v9.2/PublishAllXml`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify({}),
    })

    if (!publishRes.ok) {
      const text = await publishRes.text()
      let json
      try { json = JSON.parse(text) } catch { json = { raw: text } }
      console.error('PublishAllXml error:', json)
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${publishRes.status}`),
        details: { ...auditDetails, upstreamStatus: publishRes.status },
      })
      return Response.json({ error: 'Failed to publish all customizations', details: json }, { status: publishRes.status })
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    return Response.json({ instanceUrl, message: 'All customizations published successfully' })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) {
      return reauthRequiredResponse(e.reason, e.requiredScopes)
    }
    console.error('Publish all route error:', e)
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'dataverse.solution.publish_all',
      service: 'power-platform',
      targetType: 'solution',
      error: e,
    })
    return toClientError(e, { fallback: 'Request failed', status: 500 })
  }
}
