import 'server-only'
import { z } from 'zod'
import { requireAuthorizedTenant } from '@/lib/dal/authorized-tenant'
import { requireAccountTenantId } from '@/lib/accountTenant'
import { getGraphClientForUser } from '@/lib/graphClient'
import { readBoundedJson } from '@/lib/http/boundedJson'
import {
  MANAGED_APPS_MAX_BODY_BYTES, ManagedAppSchema, ManagedAppDetailSchema,
  ManagedAppGenerationClaimSchema,
  ManagedAppsWorkerInfoSchema, validateManagedAppLaunchUrl,
  type ManagedApp, type ManagedAppSource,
} from './contracts'
import { getManagedAppsConfig, ManagedAppsError } from './config'
import { sourceRevision, workerHeaders } from './protocol'

function readWorkerJson(source: Request | Response, maxBytes: number, status = 502) {
  return readBoundedJson(source, maxBytes, {
    status,
    createError: () => new ManagedAppsError('invalid_worker_response', status),
  })
}

export async function requireManagedAppsAccess() {
  const tenant = await requireAuthorizedTenant('portal.write')
  const config = getManagedAppsConfig()
  if (!config) throw new ManagedAppsError('worker_not_configured', 503)
  if (tenant.tenantId.toLowerCase() !== config.scope.tenantId
    || await requireAccountTenantId() !== config.scope.tenantId) {
    throw new ManagedAppsError('wrong_tenant', 403)
  }

  // Session DTOs contain no Entra object ID. Resolve /me rather than binding a
  // privileged, cached CLI identity to a mutable email address.
  const graph = await getGraphClientForUser()
  const me = z.object({ id: z.uuid(), userType: z.literal('Member') }).safeParse(
    await graph.api('/me').select('id,userType').get(),
  )
  if (!me.success || me.data.id.toLowerCase() !== config.scope.userId) {
    throw new ManagedAppsError('worker_not_enrolled_for_user', 403)
  }
  return config
}

async function requestWorker<T>(
  path: string, method: 'GET' | 'POST', value: unknown, schema: z.ZodType<T>,
) {
  const config = await requireManagedAppsAccess()
  if (!/^\/v1\/(?:config|generation-claims|apps(?:\/[a-fA-F0-9-]{36}(?:\/deploy)?)?)$/.test(path)) {
    throw new ManagedAppsError('invalid_worker_path', 400)
  }
  const body = method === 'POST' ? JSON.stringify(value) : ''
  let response: Response
  try {
    response = await fetch(`${config.url}${path}`, {
      method,
      headers: workerHeaders(config.secret, method, path, config.scope, body),
      ...(body ? { body } : {}),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    // Network, DNS, TLS, redirect, or timeout failure: the worker is unreachable or its result is unknown.
    throw new ManagedAppsError('worker_unavailable', 502)
  }
  if (!response.ok) {
    // Worker logs/CLI output must never become API error messages.
    let reconnectCode: string | undefined
    if (response.status === 409 && response.headers.get('content-type')?.includes('application/json')) {
      const reconnect = z.object({
        code: z.enum(['cli_signin_required', 'cli_identity_mismatch', 'generation_already_started']),
      }).safeParse(await readWorkerJson(response, 4096))
      if (reconnect.success) reconnectCode = reconnect.data.code
    } else {
      await response.body?.cancel()
    }
    throw new ManagedAppsError(
      reconnectCode ?? (response.status === 404 ? 'app_not_found'
        : response.status === 409 ? 'worker_conflict'
          : response.status === 403 ? 'worker_access_denied' : 'worker_unavailable'),
      [403, 404, 409, 429].includes(response.status) ? response.status : 502,
    )
  }
  const parsed = schema.safeParse(await readWorkerJson(response, MANAGED_APPS_MAX_BODY_BYTES))
  if (!parsed.success) throw new ManagedAppsError('invalid_worker_response', 502)
  return { data: parsed.data, config }
}

function validateApp(app: ManagedApp, config: NonNullable<ReturnType<typeof getManagedAppsConfig>>) {
  if (app.environmentId.toLowerCase() !== config.scope.environmentId) {
    throw new ManagedAppsError('worker_scope_mismatch', 502)
  }
  if (app.status === 'deployed' && (!app.appId || !app.launchUrl)) {
    throw new ManagedAppsError('invalid_worker_response', 502)
  }
  if (app.status !== 'deployed' && app.launchUrl !== null) {
    throw new ManagedAppsError('invalid_worker_response', 502)
  }
  if (app.launchUrl !== null) {
    try { validateManagedAppLaunchUrl(app.launchUrl, config.playerOrigin) } catch {
      throw new ManagedAppsError('invalid_launch_url', 502)
    }
  }
  return app
}

export async function getManagedAppsWorkerInfo() {
  const { data, config } = await requestWorker('/v1/config', 'GET', null, ManagedAppsWorkerInfoSchema)
  if (data.environmentId.toLowerCase() !== config.scope.environmentId) {
    throw new ManagedAppsError('worker_scope_mismatch', 502)
  }
  return data
}

export async function listManagedApps() {
  const { data, config } = await requestWorker('/v1/apps', 'GET', null,
    z.object({ apps: z.array(ManagedAppSchema).max(100) }).strict())
  data.apps.forEach(app => validateApp(app, config))
  return data
}

export async function getManagedApp(id: string) {
  const { data, config } = await requestWorker(`/v1/apps/${id}`, 'GET', null, ManagedAppDetailSchema)
  validateApp(data, config)
  if (data.id !== id || sourceRevision(data.source) !== data.revision) {
    throw new ManagedAppsError('invalid_worker_response', 502)
  }
  return data
}

export async function saveManagedApp(requestId: string, source: ManagedAppSource) {
  const { data, config } = await requestWorker('/v1/apps', 'POST',
    { requestId, source }, ManagedAppDetailSchema)
  validateApp(data, config)
  if (data.id !== requestId || data.revision !== sourceRevision(source)
    || data.revision !== sourceRevision(data.source)) {
    throw new ManagedAppsError('invalid_worker_response', 502)
  }
  return data
}

export async function claimManagedAppGeneration(requestId: string) {
  const { data } = await requestWorker('/v1/generation-claims', 'POST',
    { requestId }, ManagedAppGenerationClaimSchema)
  if (data.requestId !== requestId) throw new ManagedAppsError('invalid_worker_response', 502)
}

export async function deployManagedApp(id: string, revision: string) {
  const { data, config } = await requestWorker(`/v1/apps/${id}/deploy`, 'POST',
    { revision }, ManagedAppSchema)
  validateApp(data, config)
  if (data.id !== id || data.revision !== revision) {
    throw new ManagedAppsError('invalid_worker_response', 502)
  }
  return data
}
