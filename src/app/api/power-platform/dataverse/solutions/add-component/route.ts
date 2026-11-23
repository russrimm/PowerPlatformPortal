import type { NextRequest } from 'next/server'
import { reauthRequiredResponse, requireCsrf, requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { DataverseAddComponentSchema } from '@/lib/schemas/dataverseSolutions'
import { invalidateSolutionCaches } from '@/lib/power-platform/solutionCache.server'

/**
 * POST /api/power-platform/dataverse/solutions/add-component
 *
 * Adds a component to a solution via AddSolutionComponent.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 * - solutionUniqueName: string (required)
 * - componentId: string (required) — GUID of the component to add
 * - componentType: number (required) — component type code (e.g. 1=Entity, 26=Workflow, 61=WebResource)
 * - addRequiredComponents: boolean (default false)
 * - doNotIncludeSubcomponents: boolean (default false)
 * - includedComponentSettingsValues: string[] | null (optional)
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse
  const csrfResponse = requireCsrf(req)
  if (csrfResponse) return csrfResponse

  try {
    const parsed = DataverseAddComponentSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return Response.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
    }
    const {
      instanceUrl,
      solutionUniqueName,
      componentId,
      componentType,
      addRequiredComponents,
      doNotIncludeSubcomponents,
      includedComponentSettingsValues,
    } = parsed.data

    const access_token = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')

    const auditBase = {
      request: req,
      session,
      operation: 'dataverse.solution.add_component',
      service: 'power-platform' as const,
      targetType: 'solution',
      targetId: solutionUniqueName,
    }
    const auditDetails = { instanceHost: new URL(instanceUrl).hostname, solutionUniqueName, componentId: String(componentId), componentType: String(componentType), addRequiredComponents: Boolean(addRequiredComponents) }

    const requestBody: Record<string, unknown> = {
      SolutionUniqueName: solutionUniqueName,
      ComponentId: componentId,
      ComponentType: componentType,
      AddRequiredComponents: addRequiredComponents,
      DoNotIncludeSubcomponents: doNotIncludeSubcomponents,
    }
    if (includedComponentSettingsValues !== null) {
      requestBody.IncludedComponentSettingsValues = includedComponentSettingsValues
    }

    const addRes = await fetch(`${base}/api/data/v9.2/AddSolutionComponent`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify(requestBody),
    })

    const text = await addRes.text()
    let json
    try { json = JSON.parse(text) } catch { json = { raw: text } }

    if (!addRes.ok) {
      console.error('AddSolutionComponent error:', json)
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${addRes.status}`),
        details: { ...auditDetails, upstreamStatus: addRes.status },
      })
      return Response.json({ error: 'Failed to add solution component', details: json }, { status: addRes.status })
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    const cacheFresh = await invalidateSolutionCaches(session, instanceUrl)

    return Response.json({
      solutionComponentId: json.id,
      solutionUniqueName,
      componentId,
      componentType,
      instanceUrl,
      message: 'Component added to solution successfully',
      cacheFresh,
    })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) {
      return reauthRequiredResponse(e.reason, e.requiredScopes)
    }
    console.error('Add component route error:', e)
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'dataverse.solution.add_component',
      service: 'power-platform',
      targetType: 'solution',
      error: e,
    })
    return toClientError(e, { fallback: 'Request failed', status: 500 })
  }
}
