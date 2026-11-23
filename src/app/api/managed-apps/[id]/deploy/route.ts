import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { readPlaygroundJson } from '@/lib/azure/model-playground'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'
import { ManagedAppDeploySchema } from '@/lib/managed-apps/contracts'
import { requireManagedAppsAccess, getManagedApp, deployManagedApp } from '@/lib/managed-apps/client'
import { ManagedAppsError } from '@/lib/managed-apps/config'
import { managedAppsFailure, managedAppsResponseHeaders as headers } from '@/lib/managed-apps/responses'

export const runtime = 'nodejs'

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrf = requireCsrf(request)
  if (csrf) return csrf
  try {
    const config = await requireManagedAppsAccess()
    const id = z.uuid().safeParse((await context.params).id)
    const parsed = ManagedAppDeploySchema.safeParse(await readPlaygroundJson(request, 1024, 400))
    if (!id.success || !parsed.success) return NextResponse.json({ error: 'Invalid app request ID or source revision.' }, { status: 400, headers })
    const app = await getManagedApp(id.data)
    if (app.revision !== parsed.data.revision) throw new ManagedAppsError('reviewed_source_changed', 409)
    // An uncertain create/deploy must be reconciled, never submitted a second time.
    if (app.status === 'unknown') throw new ManagedAppsError('reconciliation_required', 409)
    const audit = {
      request, session, tenantId: config.scope.tenantId, service: 'Managed Apps',
      targetType: 'managedAppRequest', targetId: id.data, requirePersistence: true,
    }
    const details = {
      correlationId: id.data, environmentId: config.scope.environmentId,
      resourceId: app.revision,
      upstreamApi: 'Managed Apps CLI app deploy --artifact', status: 'requested',
    }
    await logSensitiveActionSuccess({ ...audit, operation: 'ManagedAppDeploymentRequested', details })
    let result
    try {
      result = await deployManagedApp(id.data, parsed.data.revision)
    } catch (error) {
      try {
        await logSensitiveActionFailure({
          ...audit, operation: 'ManagedAppDeploymentDispatch', error,
          details: { ...details, status: 'unknown' },
        })
      } catch {
        logger.error('Managed Apps deployment dispatch audit could not be persisted.')
      }
      return managedAppsFailure(error)
    }
    // Terminal deployment outcomes are durably recorded by the worker. This
    // response only acknowledges dispatch, not completion of the provider write.
    return NextResponse.json(result, { status: result.status === 'deployed' ? 200 : 202, headers })
  } catch (error) {
    return managedAppsFailure(error)
  }
}
