import { toClientError } from '@/lib/api-errors'
import { createErrorResponse, UNAUTHORIZED_RESPONSE, verifyAuth, requirePermission } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { getEnvironmentInstanceUrl, normalizeDataverseWebApiBase } from '@/lib/powerPlatformDesktopFlows'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const GuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)

const CancelSchema = z
  .object({
    environmentId: z.string().min(1),
    flowSessionId: GuidSchema,
  })
  .strict()

function basicSameOriginCheck(request: NextRequest) {
  const origin = request.headers.get('origin')
  if (!origin) return null

  try {
    const requestOrigin = new URL(request.url).origin
    if (origin !== requestOrigin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  } catch {
    // If URL parsing fails, do not block by default.
  }

  return null
}

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Cancelling a run interrupts an in-flight automation mid-execution.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const originCheck = basicSameOriginCheck(req)
  if (originCheck) return originCheck

  const auditBase = {
    request: req,
    session,
    operation: 'power-platform.desktop_flow_run.cancel',
    service: 'power-platform' as const,
    targetType: 'desktop-flow-run',
  }

  // Hoisted so the outer catch can still say which run was targeted.
  let auditDetails: Record<string, unknown> = {}
  let targetId: string | undefined

  try {
    const body = await req.json()
    const parsed = CancelSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    targetId = parsed.data.flowSessionId
    auditDetails = {
      environmentId: parsed.data.environmentId,
      flowSessionId: parsed.data.flowSessionId,
    }

    const instanceUrl = await getEnvironmentInstanceUrl(parsed.data.environmentId)
    if (!instanceUrl) {
      return NextResponse.json(
        {
          error: 'This environment does not have a Dataverse instance URL available',
          details:
            'Desktop flows are stored in Dataverse. Ensure this environment has Dataverse provisioned and that linkedEnvironmentMetadata.instanceUrl is available.',
        },
        { status: 400 }
      )
    }

    const webApiBase = normalizeDataverseWebApiBase(instanceUrl)
    const { accessToken: userAccessToken, idToken: userIdToken, refreshToken } = await getServerTokens()

    if (!userAccessToken && !userIdToken && !refreshToken) {
      return NextResponse.json(
        { error: 'No user token available. Please sign out and sign in again.' },
        { status: 401 }
      )
    }

    const dataverseToken = await getDataverseDelegatedToken({
      userAccessToken,
      userIdToken,
      refreshToken,
      instanceUrl: webApiBase,
    })

    const url = `${webApiBase}/api/data/v9.2/flowsessions(${parsed.data.flowSessionId})/Microsoft.Dynamics.CRM.CancelDesktopFlowRun`

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dataverseToken}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (!response.ok) {
      const text = await response.text()
      // Dataverse reports a rejected cancel as a status code, not a throw.
      await logSensitiveActionFailure({
        ...auditBase,
        targetId,
        error: { statusCode: response.status, message: text.substring(0, 200) },
        details: auditDetails,
      })
      return createErrorResponse('Failed to cancel desktop flow run', response.status, {
        upstream: text,
      })
    }

    await logSensitiveActionSuccess({ ...auditBase, targetId, details: auditDetails })
    return NextResponse.json({ success: true })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, targetId, error, details: auditDetails })
    return toClientError(error, { fallback: 'Unexpected error canceling desktop flow run', status: 500 })
  }
}
