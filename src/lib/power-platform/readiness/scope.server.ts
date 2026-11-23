import 'server-only'

import { z } from 'zod'
import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { GUID_RE, normalizeDataverseUrl } from '@/lib/validators'
import {
  ReadinessEnvironmentIdSchema, ReadinessGuidSchema,
  type ConfigurationEvidence, type EnvironmentListResponse, type EnvironmentSummary, type Evidence,
} from './contracts'
import { ReadinessProviderError, readReadinessCollection, readinessSignal } from './transport.server'
import { requireAccountTenantId } from '@/lib/accountTenant'

export async function authorizeReadinessTenant(requestedTenantId?: string) {
  const context = await authorizeTenant('portal.read', requestedTenantId)
  const configured = await requireAccountTenantId()
  if (!configured || !GUID_RE.test(configured) || context.tenantId.toLowerCase() !== configured.toLowerCase()) {
    throw new TenantAccessError('Readiness requires the configured delegated tenant.', 403)
  }
  return context
}

const EnvironmentRowSchema = z.object({
  id: ReadinessEnvironmentIdSchema,
  tenantId: ReadinessGuidSchema,
  displayName: z.string().min(1).max(500),
  url: z.string().nullable().optional(),
  adminMode: z.string().max(100).nullable().optional(),
  backgroundOperationsState: z.string().max(100).nullable().optional(),
  type: z.string().max(100).nullable().optional(),
  state: z.string().max(100).nullable().optional(),
})

async function readEnvironments(requestedTenantId?: string, signal?: AbortSignal, environmentId?: string) {
  const context = await authorizeReadinessTenant(requestedTenantId)
  if (environmentId !== undefined && !ReadinessEnvironmentIdSchema.safeParse(environmentId).success) {
    throw new TenantAccessError('Invalid environment identifier.', 400)
  }
  const url = new URL('https://api.powerplatform.com/environmentmanagement/environments')
  url.searchParams.set('api-version', '2024-10-01')
  if (environmentId) url.searchParams.set('ids', environmentId)
  const evidence = await readReadinessCollection(url, EnvironmentRowSchema, async () => {
    const current = await authorizeReadinessTenant(context.tenantId)
    if (current.userId !== context.userId) throw new TenantAccessError('Readiness caller changed.', 403)
    return getPowerPlatformTokenForUser()
  }, readinessSignal(signal), { nextLinkKey: '@odata.nextlink' })
  const rows = evidence.items.map(row => {
    if (row.tenantId.toLowerCase() !== context.tenantId.toLowerCase()) {
      throw new TenantAccessError('Environment tenant does not match the authorized scope.', 403)
    }
    if (environmentId && row.id.toLowerCase() !== environmentId.toLowerCase()) {
      throw new TenantAccessError('Environment does not match the requested scope.', 403)
    }
    const instanceUrl = row.url ? normalizeDataverseUrl(row.url) : null
    if (row.url && !instanceUrl) throw new ReadinessProviderError('unsupported')
    const summary: EnvironmentSummary = { id: row.id, displayName: row.displayName, instanceUrl }
    const configuration: Evidence<ConfigurationEvidence> = { state: 'complete', items: [] }
    for (const name of ['adminMode', 'backgroundOperationsState', 'type', 'state'] as const) {
      const value = row[name]
      if (value === undefined || value === null || !/^[A-Za-z0-9 _-]{1,100}$/.test(value)) {
        configuration.state = 'partial'
      } else {
        configuration.items.push({ name, value })
      }
    }
    return { summary, configuration }
  })
  if (new Set(rows.map(row => row.summary.id.toLowerCase())).size !== rows.length) {
    throw new ReadinessProviderError('unavailable')
  }
  return { tenantId: context.tenantId, rows, complete: evidence.state === 'complete' }
}

export async function listReadinessEnvironments(requestedTenantId?: string, signal?: AbortSignal): Promise<EnvironmentListResponse> {
  const result = await readEnvironments(requestedTenantId, signal)
  return { tenantId: result.tenantId, environments: result.rows.map(row => row.summary), complete: result.complete }
}

export async function readReadinessEnvironment(environmentId: string, requestedTenantId?: string, signal?: AbortSignal) {
  const result = await readEnvironments(requestedTenantId, signal, environmentId)
  if (!result.complete) throw new ReadinessProviderError('unavailable')
  if (result.rows.length !== 1) throw new TenantAccessError('Environment is unavailable in the authorized scope.', 404)
  return result.rows[0]
}

export async function resolveReadinessEnvironment(
  environmentId: string, requestedTenantId?: string, signal?: AbortSignal,
): Promise<EnvironmentSummary> {
  return (await readReadinessEnvironment(environmentId, requestedTenantId, signal)).summary
}
