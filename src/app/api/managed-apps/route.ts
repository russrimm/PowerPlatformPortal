import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { readPlaygroundJson } from '@/lib/azure/model-playground'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rateLimiter'
import { ManagedAppPromptSchema } from '@/lib/managed-apps/contracts'
import { ManagedAppsError } from '@/lib/managed-apps/config'
import { requireManagedAppsAccess, listManagedApps, getManagedApp, saveManagedApp, getManagedAppsWorkerInfo, claimManagedAppGeneration } from '@/lib/managed-apps/client'
import { generateManagedAppSource } from '@/lib/managed-apps/generate'
import { managedAppsFailure, managedAppsResponseHeaders as headers } from '@/lib/managed-apps/responses'

export const runtime = 'nodejs'
export const maxDuration = 180

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  try {
    return NextResponse.json(await listManagedApps(), { headers })
  } catch (error) {
    return managedAppsFailure(error)
  }
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrf = requireCsrf(request)
  if (csrf) return csrf
  try {
    const config = await requireManagedAppsAccess()
    const parsed = ManagedAppPromptSchema.safeParse(await readPlaygroundJson(request, 40_000, 400))
    if (!parsed.success) return NextResponse.json({ error: 'Provide a description of 10 to 8,000 characters and a valid request and environment ID.' }, { status: 400, headers })
    const { requestId, environmentId, prompt } = parsed.data
    if (environmentId.toLowerCase() !== config.scope.environmentId) {
      throw new ManagedAppsError('environment_changed', 409)
    }
    // A persisted draft is reusable; a durable claim below protects the earlier
    // inference-to-storage window, including concurrent requests and restarts.
    try {
      return NextResponse.json(await getManagedApp(requestId), { headers })
    } catch (error) {
      if (!(error instanceof ManagedAppsError && error.code === 'app_not_found')) throw error
    }
    const limit = await checkRateLimit({
      ip: 'managed-apps', user: `${config.scope.tenantId}:${config.scope.userId}`,
      route: '/api/managed-apps', bucket: 'write', authenticated: true,
    })
    if (!limit.allowed) {
      return NextResponse.json({ error: 'Too many generation requests. Try again later.' }, {
        status: 429, headers: { ...headers, 'Retry-After': String(limit.retryAfterSeconds) },
      })
    }
    const worker = await getManagedAppsWorkerInfo()
    if (!worker.signedIn) throw new ManagedAppsError('cli_signin_required', 409)
    const audit = {
      request, session, tenantId: config.scope.tenantId, service: 'Managed Apps',
      targetType: 'managedAppRequest', targetId: requestId, requirePersistence: true,
    }
    const details = { correlationId: requestId, environmentId, upstreamApi: 'Microsoft Foundry chat completions', status: 'requested' }
    await logSensitiveActionSuccess({ ...audit, operation: 'ManagedAppGenerationRequested', details })
    await claimManagedAppGeneration(requestId)
    let result
    let generated = false
    try {
      const source = await generateManagedAppSource(prompt, request.signal)
      generated = true
      result = await saveManagedApp(requestId, source)
    } catch (error) {
      try {
        await logSensitiveActionFailure({ ...audit, operation: 'ManagedAppGenerationFinished', error, details: { ...details, status: generated ? 'unknown' : 'failed' } })
      } catch {
        logger.error('Managed Apps generation failure audit could not be persisted.')
      }
      return managedAppsFailure(error, { generationClaimed: true })
    }
    try {
      await logSensitiveActionSuccess({ ...audit, operation: 'ManagedAppGenerationFinished', details: { ...details, status: 'ready' } })
    } catch {
      logger.error('Managed Apps generation result audit could not be persisted.')
      return NextResponse.json({ ...result, auditWarning: true }, { status: 201, headers })
    }
    return NextResponse.json(result, { status: 201, headers })
  } catch (error) {
    return managedAppsFailure(error)
  }
}
