import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getManagedApp, requireManagedAppsAccess } from '@/lib/managed-apps/client'
import { logSensitiveActionSuccess } from '@/lib/securityAudit'
import { managedAppsFailure, managedAppsResponseHeaders as headers } from '@/lib/managed-apps/responses'

export const runtime = 'nodejs'

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  try {
    const id = z.uuid().safeParse((await context.params).id)
    if (!id.success) return NextResponse.json({ error: 'Invalid app request ID.' }, { status: 400, headers })
    const config = await requireManagedAppsAccess()
    const app = await getManagedApp(id.data)
    await logSensitiveActionSuccess({
      request: _request, session, tenantId: config.scope.tenantId,
      operation: 'ManagedAppSourceRead', service: 'Managed Apps',
      targetType: 'managedAppRequest', targetId: id.data, requirePersistence: true,
      details: { environmentId: app.environmentId, resourceId: app.revision },
    })
    return NextResponse.json(app, { headers })
  } catch (error) {
    return managedAppsFailure(error)
  }
}
