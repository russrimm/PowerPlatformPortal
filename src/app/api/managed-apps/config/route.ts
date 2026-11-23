import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { requireAuthorizedTenant } from '@/lib/dal/authorized-tenant'
import { getRoleFromSession } from '@/lib/rbac'
import {
  getManagedAppsConfig, getManagedAppsGenerationConfig, inspectManagedAppsSetup,
} from '@/lib/managed-apps/config'
import { getManagedAppsWorkerInfo } from '@/lib/managed-apps/client'
import { managedAppsFailure, managedAppsResponseHeaders as headers } from '@/lib/managed-apps/responses'

export const runtime = 'nodejs'

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  try {
    await requireAuthorizedTenant('portal.write')
    // Incomplete or invalid settings are an actionable setup state, not a failed request.
    const inspected = inspectManagedAppsSetup()
    const configured = inspected.worker.state === 'configured' && getManagedAppsConfig() !== null
    const generationConfigured = inspected.generation.state === 'configured'
      && getManagedAppsGenerationConfig() !== null
    const worker = configured ? await getManagedAppsWorkerInfo() : null
    // Setting names are administrator-only operational detail.
    const canViewSettingNames = getRoleFromSession(session) === 'admin'
    const area = (value: typeof inspected.worker) => canViewSettingNames ? value : { state: value.state }
    const setup = {
      worker: area(inspected.worker), generation: area(inspected.generation), canViewSettingNames,
    }
    return NextResponse.json({ configured, generationConfigured, worker, setup }, { headers })
  } catch (error) {
    return managedAppsFailure(error)
  }
}
