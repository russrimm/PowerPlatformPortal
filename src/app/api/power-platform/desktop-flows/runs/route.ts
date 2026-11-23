import { toClientError } from '@/lib/api-errors'
import { createErrorResponse, UNAUTHORIZED_RESPONSE, verifyAuth, requirePermission } from '@/lib/api-auth'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { getEnvironmentInstanceUrl, normalizeDataverseWebApiBase } from '@/lib/powerPlatformDesktopFlows'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { cache5min } from '@/lib/cache'

const GuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)

const RunSchema = z
  .object({
    environmentId: z.string().min(1),
    workflowId: GuidSchema,
    connectionName: z.string().min(1),
    connectionType: z.number().int().optional(),
    runMode: z.enum(['attended', 'unattended']).optional(),
    runPriority: z.enum(['normal', 'high']).optional(),
    timeout: z.number().int().positive().max(86400).optional(),
    inputs: z.union([z.string(), z.record(z.string(), z.any())]).optional(),
    callbackUrl: z.string().url().optional(),
  })
  .strict()

const StatusSchema = z
  .object({
    environmentId: z.string().min(1),
    flowSessionId: GuidSchema,
    includeOutputs: z.string().optional(),
  })
  .passthrough()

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

function buildRunPayload(parsed: z.infer<typeof RunSchema>) {
  const payload: Record<string, unknown> = {
    runMode: parsed.runMode ?? 'attended',
    runPriority: parsed.runPriority ?? 'normal',
    connectionName: parsed.connectionName,
  }

  if (parsed.timeout !== undefined) payload.timeout = parsed.timeout
  if (parsed.callbackUrl) payload.callbackUrl = parsed.callbackUrl
  if (parsed.connectionType !== undefined) payload.connectionType = parsed.connectionType

  if (parsed.inputs !== undefined) {
    if (typeof parsed.inputs === 'string') {
      payload.inputs = parsed.inputs
    } else {
      payload.inputs = JSON.stringify(parsed.inputs)
    }
  }

  return payload
}

async function resolveDataverseAccess(environmentId: string) {
  const instanceUrl = await getEnvironmentInstanceUrl(environmentId)
  if (!instanceUrl) {
    return {
      error: NextResponse.json(
        {
          error: 'This environment does not have a Dataverse instance URL available',
          details:
            'Desktop flows are stored in Dataverse. Ensure this environment has Dataverse provisioned and that linkedEnvironmentMetadata.instanceUrl is available.',
        },
        { status: 400 }
      ),
    }
  }

  const webApiBase = normalizeDataverseWebApiBase(instanceUrl)
  const { accessToken: userAccessToken, idToken: userIdToken, refreshToken } = await getServerTokens()

  if (!userAccessToken && !userIdToken && !refreshToken) {
    return {
      error: NextResponse.json(
        { error: 'No user token available. Please sign out and sign in again.' },
        { status: 401 }
      ),
    }
  }

  const dataverseToken = await getDataverseDelegatedToken({
    userAccessToken,
    userIdToken,
    refreshToken,
    instanceUrl: webApiBase,
  })

  return { webApiBase, dataverseToken }
}

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const originCheck = basicSameOriginCheck(req)
  if (originCheck) return originCheck

  const auditBase = {
    request: req,
    session,
    operation: 'power-platform.desktop-flow.run',
    service: 'power-platform' as const,
    targetType: 'desktop-flow',
  }
  let auditDetails: Record<string, unknown> = {}

  try {
    const body = await req.json()
    const parsed = RunSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const access = await resolveDataverseAccess(parsed.data.environmentId)
    if ('error' in access) return access.error

    const { webApiBase, dataverseToken } = access
    const runPayload = buildRunPayload(parsed.data)
    const url = `${webApiBase}/api/data/v9.2/workflows(${parsed.data.workflowId})/Microsoft.Dynamics.CRM.RunDesktopFlow`

    // Record what will execute and how, never the inputs themselves — those are
    // caller-supplied automation arguments and can carry business data.
    auditDetails = {
      environmentId: parsed.data.environmentId,
      workflowId: parsed.data.workflowId,
      connectionName: parsed.data.connectionName,
      runMode: parsed.data.runMode ?? 'attended',
      runPriority: parsed.data.runPriority ?? 'normal',
      timeoutSeconds: parsed.data.timeout,
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dataverseToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify(runPayload),
    })

    if (!response.ok) {
      const text = await response.text()
      // Dataverse returns a non-2xx here rather than throwing, so this branch
      // must record the failure explicitly or a rejected run logs as a success.
      await logSensitiveActionFailure({
        ...auditBase,
        targetId: parsed.data.workflowId,
        error: new Error(`Upstream returned ${response.status}`),
        details: { ...auditDetails, upstreamStatus: response.status },
      })
      return createErrorResponse('Failed to trigger desktop flow run', response.status, {
        upstream: text,
      })
    }

    const json = (await response.json()) as Record<string, unknown>
    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: parsed.data.workflowId,
      details: auditDetails,
    })
    return NextResponse.json(json)
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error, details: auditDetails })
    return toClientError(error, { fallback: 'Unexpected error triggering desktop flow', status: 500 })
  }
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const parsedQuery = StatusSchema.safeParse(Object.fromEntries(new URL(req.url).searchParams))
    if (!parsedQuery.success) {
      return NextResponse.json(
        { error: 'Invalid query parameters', details: parsedQuery.error.flatten() },
        { status: 400 }
      )
    }

    const { environmentId, flowSessionId } = parsedQuery.data
    const includeOutputs = parsedQuery.data.includeOutputs === 'true'

    const access = await resolveDataverseAccess(environmentId)
    if ('error' in access) return access.error

    const { webApiBase, dataverseToken } = access
    const statusUrl = `${webApiBase}/api/data/v9.2/flowsessions(${flowSessionId})?$select=statuscode,statecode,startedon,completedon`

    const statusResponse = await fetch(statusUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${dataverseToken}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (!statusResponse.ok) {
      const text = await statusResponse.text()
      return createErrorResponse('Failed to fetch desktop flow run status', statusResponse.status, {
        upstream: text,
      })
    }

    const statusJson = (await statusResponse.json()) as Record<string, unknown>
    if (!includeOutputs) {
      return NextResponse.json({ status: statusJson })
    }

    const outputsUrl = `${webApiBase}/api/data/v9.2/flowsessions(${flowSessionId})/outputs/$value`
    const outputsResponse = await fetch(outputsUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${dataverseToken}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (!outputsResponse.ok) {
      const text = await outputsResponse.text()
      return NextResponse.json({
        status: statusJson,
        outputsError: text,
      })
    }

    const contentType = outputsResponse.headers.get('content-type') || ''
    const outputsData = contentType.includes('application/json')
      ? await outputsResponse.json()
      : await outputsResponse.text()

    return NextResponse.json({ status: statusJson, outputs: outputsData })
  } catch (error) {
    return toClientError(error, { fallback: 'Unexpected error fetching desktop flow run status', status: 500 })
  }
}
