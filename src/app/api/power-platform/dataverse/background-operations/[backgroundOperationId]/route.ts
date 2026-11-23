import { NextResponse } from 'next/server'

import { withRouteTemplate } from '@/lib/routeTemplate'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { dataverseRequest } from '@/lib/upstream/dataverseRequest'
import { isValidDataverseUrl, GUID_RE } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface RouteContext {
  params: Promise<{ backgroundOperationId: string }>
}

function normalizeInstanceUrl(instanceUrl: string | null): string | null {
  if (!instanceUrl) return null
  try {
    const parsed = new URL(instanceUrl)
    const normalized = `${parsed.protocol}//${parsed.host}`
    if (!isValidDataverseUrl(normalized)) return null
    return normalized
  } catch {
    return null
  }
}

function getInstanceUrl(request: Request): string | null {
  const headerValue = request.headers.get('x-dataverse-url')
  if (headerValue) return normalizeInstanceUrl(headerValue)

  const fromQuery = new URL(request.url).searchParams.get('instanceUrl')
  return normalizeInstanceUrl(fromQuery)
}

export const GET = withRouteTemplate(async ({ request, params }) => {
  const context = params as RouteContext
  const { backgroundOperationId } = await context.params
  const operationId = backgroundOperationId?.trim()
  if (!operationId || !GUID_RE.test(operationId)) {
    return NextResponse.json({ error: 'Invalid backgroundOperationId (must be a GUID)' }, { status: 400 })
  }

  const instanceUrl = getInstanceUrl(request)
  if (!instanceUrl) {
    return NextResponse.json({ error: 'A valid instanceUrl is required (query or x-dataverse-url header)' }, { status: 400 })
  }

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const response = await dataverseRequest(
    `${instanceUrl}/api/data/v9.2/backgroundoperations(${encodeURIComponent(operationId)})`,
    {
      method: 'GET',
      token,
      headers: {
        Accept: 'application/json',
      },
    }
  )

  if (!response.ok) {
    return NextResponse.json({
      error: 'Failed to fetch background operation',
      status: response.status,
      details: response.error?.raw,
      hint: response.error?.hint,
    }, { status: response.status })
  }

  return NextResponse.json(response.data)
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to get Dataverse background operation',
})

export const DELETE = withRouteTemplate(async ({ request, params, session }) => {
  const context = params as RouteContext
  const { backgroundOperationId } = await context.params
  const operationId = backgroundOperationId?.trim()
  if (!operationId || !GUID_RE.test(operationId)) {
    return NextResponse.json({ error: 'Invalid backgroundOperationId (must be a GUID)' }, { status: 400 })
  }

  const auditBase = {
    request,
    session,
    operation: 'DataverseBackgroundOperationCancel',
    service: 'PowerPlatform',
    targetType: 'dataverseBackgroundOperation',
    targetId: operationId,
  } as const
  const auditDetails = {
    upstreamApi: 'Dataverse /api/data/v9.2/backgroundoperations',
    actorRole: getRoleFromSession(session),
  }

  const instanceUrl = getInstanceUrl(request)
  if (!instanceUrl) {
    return NextResponse.json({ error: 'A valid instanceUrl is required (query or x-dataverse-url header)' }, { status: 400 })
  }

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    await logSensitiveActionFailure({ ...auditBase, error: { statusCode: 401 }, details: auditDetails })
    return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const response = await dataverseRequest(
    `${instanceUrl}/api/data/v9.2/backgroundoperations(${encodeURIComponent(operationId)})`,
    {
      method: 'DELETE',
      token,
    }
  )

  // dataverseRequest returns a result object rather than throwing, so the
  // template's catch would otherwise record an upstream failure as a success.
  if (!response.ok) {
    await logSensitiveActionFailure({ ...auditBase, error: { statusCode: response.status }, details: auditDetails })
    return NextResponse.json({
      error: 'Failed to cancel background operation',
      status: response.status,
      details: response.error?.raw,
      hint: response.error?.hint,
    }, { status: response.status })
  }

  await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
  return NextResponse.json({ success: true, cancelled: true, backgroundOperationId: operationId })
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to cancel Dataverse background operation',
})
