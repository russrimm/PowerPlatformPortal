import { NextResponse } from 'next/server'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { isRefreshRequest, keyForRefresh, readCachedValue, scopeCacheKey, writeCachedValue } from '@/lib/cache'
import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import { loadReclamationBase } from '@/lib/power-platform/license-reclamation/base.server'
import { evaluateReclamation } from '@/lib/power-platform/license-reclamation/evaluate'
import type { ActivitySource, ReclamationBaseDataset } from '@/lib/power-platform/license-reclamation/types'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { parseReclamationDays } from '@/lib/schemas/power-platform-license-reclamation'

/**
 * GET /api/power-platform/licensing/reclamation?days=90
 *
 * Read-only report of users who hold a premium Power Apps or Power Automate license and show no
 * use for more than `days` days (1 to 730, default 90). Nothing here removes or changes a license.
 *
 * Sources, each with its own availability so a failed read never looks like "no inactive users":
 *   - Microsoft Graph (delegated): `/subscribedSkus` and `/users` with `licenseAssignmentStates`,
 *     plus `signInActivity` when the signed-in administrator may read it.
 *   - Power Apps launches: not connected in this portal, so the report says so and falls back to
 *     disabled accounts and sign-in inactivity.
 *   - Power Automate runs have no documented per-user source and are reported as not measured.
 *
 * The inactivity period is applied after the cached read, so every `days` value shares it.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

const CACHE_SECONDS = 600
const NO_STORE = { 'Cache-Control': 'private, no-store' }
const GRAPH_SCOPES = ['User.Read.All', 'LicenseAssignment.Read.All']

// The audit store that records Power Apps launches is not part of this portal.
const ACTIVITY_SOURCE: ActivitySource = { status: 'unavailable', reason: 'not-configured' }

function statusOf(error: unknown): number | undefined {
  const candidate = error as { statusCode?: unknown; status?: unknown } | null
  const status = candidate?.statusCode ?? candidate?.status
  return typeof status === 'number' ? status : undefined
}

function failure(status: number, body: Record<string, unknown>, headers?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } })
}

function mapFailure(error: unknown): NextResponse {
  if (error instanceof TenantAccessError) {
    if (error.status === 401) return failure(401, { error: 'Your portal session is not valid.', requiresAuth: true })
    if (error.requiredPermission) {
      return failure(403, {
        error: 'Your portal role cannot read license reclamation.',
        code: 'portal_permission_required',
        requiredPermission: error.requiredPermission,
      })
    }
    return failure(403, { error: 'License reclamation is unavailable for the selected tenant.' })
  }

  const status = statusOf(error)
  if (status === 403) {
    // Graph refused the read. The sign-in column degrades on its own, so this is the license or user read.
    return failure(403, {
      error: 'Microsoft Graph denied the license read.',
      consentRequired: true,
      requiredScopes: GRAPH_SCOPES,
    })
  }
  if (status === 429) {
    return failure(429, { error: 'Microsoft Graph is busy. Try again in a moment.', code: 'throttled' }, { 'Retry-After': '30' })
  }
  console.error('[License Reclamation] Read failed:', error instanceof Error ? error.name : 'error', status ?? '')
  return failure(502, { error: 'Microsoft Graph could not return license data. Try again later.', code: 'unavailable' })
}

export const GET = withRouteTemplate(async ({ request, session }) => {
  const parsedDays = parseReclamationDays(new URL(request.url).searchParams.get('days'))
  if (!parsedDays.ok) return failure(400, { error: parsedDays.message })
  const forceRefresh = isRefreshRequest(request)

  try {
    const tenant = await authorizeTenant('portal.read')
    // Delegated Graph tokens use the configured sign-in authority, not the active-tenant selector.
    if (tenant.tenantId.toLowerCase() !== session.user?.tenantId?.toLowerCase()) {
      throw new TenantAccessError('License reclamation is unavailable for the selected tenant.', 403)
    }

    const key = await keyForRefresh(
      scopeCacheKey('power-platform:license-reclamation:base', session, { tenant: tenant.tenantId }),
      forceRefresh,
    )
    let base = await readCachedValue<ReclamationBaseDataset>(key)
    if (!base) {
      const loaded = await loadReclamationBase()
      base = loaded.dataset
      // A partial holder list is returned to this caller but never stored for the next one.
      if (loaded.cacheable) await writeCachedValue(key, base, CACHE_SECONDS)
    }

    return Response.json(evaluateReclamation(base, ACTIVITY_SOURCE, { days: parsedDays.days }), { headers: NO_STORE })
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) throw error
    return mapFailure(error)
  }
})
