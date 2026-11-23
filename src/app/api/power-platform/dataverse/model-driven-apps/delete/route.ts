/**
 * POST /api/power-platform/dataverse/model-driven-apps/delete
 *
 * Permanently deletes a model-driven app (appmodule entity) from a Dataverse environment.
 *
 * Body (JSON):
 * - instanceUrl: string (required) — Dataverse org URL (e.g. https://org.crm.dynamics.com)
 * - appId:       string (required) — GUID of the appmodule (appmoduleid)
 * - appName:     string (optional) — display name for audit logging
 */
import { NextResponse } from 'next/server'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseAppDeleteSchema } from '@/lib/schemas/dataverseDestructive'
import { logSensitiveAction } from '@/lib/securityAudit'

export const POST = withRouteTemplate(async ({ request, session }) => {
  try {
    const parsed = DataverseAppDeleteSchema.safeParse(await request.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid model-driven app delete request', issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { instanceUrl, appId, appName } = parsed.data
    const accessToken = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')

    const deleteRes = await fetch(`${base}/api/data/v9.2/appmodules(${appId})`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (!deleteRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.model-driven-app.delete',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'model-driven-app',
        targetId: appId,
        details: { action: 'delete', upstreamStatus: deleteRes.status },
      })
      return NextResponse.json({ error: 'Failed to delete model-driven app' }, { status: deleteRes.status })
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.model-driven-app.delete',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'model-driven-app',
      targetId: appId,
      details: { action: 'delete', upstreamStatus: deleteRes.status },
    })
    return NextResponse.json({ success: true, appId, appName })
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) throw error
    console.error(
      '[Model-Driven App Delete] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    return NextResponse.json({ error: 'Failed to delete model-driven app' }, { status: 500 })
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to delete model-driven app',
})
