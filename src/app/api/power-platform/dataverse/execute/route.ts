import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseExecuteRequestSchema } from '@/lib/schemas/dataverseOperations'
import { logSensitiveAction } from '@/lib/securityAudit'
import { dataverseRequest } from '@/lib/upstream/dataverseRequest'
import { escapeODataLiteral } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function encodeODataStringLiteral(value: string): string {
  const escaped = escapeODataLiteral(value)
  return `%27${encodeURIComponent(escaped).replace(/'/g, '%27')}%27`
}

/**
 * Execute Dataverse Web API Functions and Actions
 * POST /api/power-platform/dataverse/execute
 * 
 * Execute bound/unbound functions and actions.
 * Docs: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/use-web-api-actions
 * Docs: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/use-web-api-functions
 */

export const POST = withRouteTemplate(async ({ request, session }) => {
  const parsed = DataverseExecuteRequestSchema.safeParse(await request.json())
  if (!parsed.success) {
    return Response.json(
      { error: 'Invalid Dataverse execute request', issues: parsed.error.issues },
      { status: 400 },
    )
  }

  const { type, name, bound, entitySet, recordId, parameters, instanceUrl } = parsed.data
  const token = await getUserDataverseToken(instanceUrl)

  const baseUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2`
  let url: string
  let method: 'GET' | 'POST' = 'GET'
  let body: any = null

  if (type === 'function') {
    method = 'GET'

    if (bound) {
      let functionCall = name
      if (parameters && Object.keys(parameters).length > 0) {
        const paramStr = Object.entries(parameters)
          .map(([key, value]) => {
            if (typeof value === 'string') {
              return `${key}=${encodeODataStringLiteral(value)}`
            }
            if (value === null) return `${key}=null`
            return `${key}=${value}`
          })
          .join(',')
        functionCall = `${name}(${paramStr})`
      }
      url = `${baseUrl}/${entitySet}(${recordId})/Microsoft.Dynamics.CRM.${functionCall}`
    } else {
      let functionCall = name
      if (parameters && Object.keys(parameters).length > 0) {
        const paramStr = Object.entries(parameters)
          .map(([key, value]) => {
            if (typeof value === 'string') {
              return `${key}=${encodeODataStringLiteral(value)}`
            }
            if (value === null) return `${key}=null`
            return `${key}=${value}`
          })
          .join(',')
        functionCall = `${name}(${paramStr})`
      }
      url = `${baseUrl}/${functionCall}`
    }
  } else {
    method = 'POST'

    if (bound) {
      url = `${baseUrl}/${entitySet}(${recordId})/Microsoft.Dynamics.CRM.${name}`
    } else {
      url = `${baseUrl}/${name}`
    }

    if (parameters && Object.keys(parameters).length > 0) {
      body = parameters
    }
  }

  const result = await dataverseRequest(url, {
    method,
    token,
    body,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
  })

  if (!result.ok) {
    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.execute',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'dataverse-operation',
      targetId: name,
      details: {
        action: type,
        upstreamStatus: result.status,
      },
    })
    return Response.json({
      error: `Failed to execute ${type}`,
      type,
      name,
      status: result.status,
      hint: result.error?.hint,
    }, { status: result.status })
  }

  await logSensitiveAction({
    request,
    session,
    operation: 'dataverse.execute',
    service: 'power-platform',
    resultStatus: 'success',
    targetType: 'dataverse-operation',
    targetId: name,
    details: {
      action: type,
      upstreamStatus: result.status,
    },
  })

  return Response.json({
    success: true,
    type,
    name,
    data: result.data ?? null,
  }, { status: 200 })
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Dataverse execute failed',
})
