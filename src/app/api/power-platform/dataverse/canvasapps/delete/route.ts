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
        { error: 'Invalid canvas app delete request', issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { instanceUrl, appId, appName } = parsed.data
    const token = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')
    const deleteRes = await fetch(`${base}/api/data/v9.2/canvasapps(${appId})`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (!deleteRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.canvas-app.delete',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'canvas-app',
        targetId: appId,
        details: { action: 'delete', upstreamStatus: deleteRes.status },
      })
      return NextResponse.json({ error: 'Failed to delete canvas app' }, { status: deleteRes.status })
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.canvas-app.delete',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'canvas-app',
      targetId: appId,
      details: { action: 'delete', upstreamStatus: deleteRes.status },
    })
    return NextResponse.json({ success: true, appId, appName })
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) throw error
    console.error(
      '[Canvas App Delete] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    return NextResponse.json({ error: 'Failed to delete canvas app' }, { status: 500 })
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to delete canvas app',
})
