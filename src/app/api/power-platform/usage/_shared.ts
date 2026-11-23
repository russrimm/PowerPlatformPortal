/**
 * Shared helpers for the Power Platform tenant usage APIs.
 *
 * These are the endpoints the Power Platform admin center (PPAC) "Usage" pages
 * call. They live on the *tenant-scoped* host, not on the public
 * `api.powerplatform.com` alias:
 *
 *   https://{tenantHost}/usage/PowerAppsUsage(from=2026-07-08,to=2026-08-05)
 *     ?$top=50&$orderby=ActiveUsers desc&$count=true&api-version=1
 *
 *   https://{tenantHost}/usage/CopilotStudioUsage(from=...,to=...)
 *     ?$top=50&$orderby=ActiveSessions desc&$count=true&api-version=1
 *
 *   https://{tenantHost}/usage/CopilotStudioTimeSeries
 *     ?timeGrain=Day&$filter=Date ge 2026-07-08 and Date le 2026-08-05
 *     &$orderby=Date asc&$top=50&api-version=1
 *
 * where `{tenantHost}` is derived from the Entra tenant GUID — see
 * `buildTenantApiHost()` in `@/lib/power-platform/env-host`.
 *
 * Auth: delegated (OBO) token for `https://api.powerplatform.com/.default`.
 * The caller must hold Power Platform Administrator (or Global Administrator).
 */

import 'server-only'

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { buildTenantApiHost } from '@/lib/power-platform/env-host'
import { requireAccountTenantId } from '@/lib/accountTenant'

export const USAGE_API_VERSION = '1'

export type UsageWorkload = 'powerApps' | 'powerAutomate' | 'copilotStudio'
export type UsageView = 'summary' | 'timeseries'

interface WorkloadDatasets {
  /** Aggregated per-resource rows, e.g. one row per app / flow / agent. */
  summary: string
  /** Per-interval rollup used to draw trend charts. */
  timeseries: string
  /**
   * Default `$orderby` for the summary dataset. Only set where the exact field
   * name is known from a captured PPAC request — an unknown field makes the
   * upstream reject the whole call with 400.
   */
  defaultSummaryOrderBy?: string
}

export const USAGE_DATASETS: Record<UsageWorkload, WorkloadDatasets> = {
  powerApps: {
    summary: 'PowerAppsUsage',
    timeseries: 'PowerAppsTimeSeries',
    defaultSummaryOrderBy: 'ActiveUsers desc',
  },
  powerAutomate: {
    summary: 'PowerAutomateUsage',
    timeseries: 'PowerAutomateTimeSeries',
    // PPAC's Power Automate usage grid sorts client-side; leaving $orderby off
    // avoids guessing a field name the service would reject with a 400.
    defaultSummaryOrderBy: undefined,
  },
  copilotStudio: {
    summary: 'CopilotStudioUsage',
    timeseries: 'CopilotStudioTimeSeries',
    defaultSummaryOrderBy: 'ActiveSessions desc',
  },
}

export async function resolveTenantId(): Promise<string> {
  return requireAccountTenantId()
}

export async function getUsageApiBase(): Promise<string> {
  return `https://${buildTenantApiHost(await resolveTenantId())}/usage`
}

export async function getPowerPlatformTokenForUser(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  const token = await getPowerPlatformDelegatedToken({
    userAccessToken: accessToken,
    userIdToken: idToken,
    refreshToken,
  })

  if (!token) {
    throw new Error('Failed to obtain Power Platform access token')
  }
  return token
}

/**
 * Build the URL for one usage dataset.
 *
 * The OData function segment `Dataset(from=...,to=...)` must NOT be
 * percent-encoded, so it is concatenated rather than passed through
 * URLSearchParams. `from`/`to` are validated as `YYYY-MM-DD` by the caller.
 */
export async function buildUsageUrl(options: {
  workload: UsageWorkload
  view: UsageView
  from: string
  to: string
  top: number
  orderBy?: string
  timeGrain?: string
}): Promise<string> {
  const { workload, view, from, to, top, orderBy, timeGrain } = options
  const datasets = USAGE_DATASETS[workload]
  const base = await getUsageApiBase()
  const params = new URLSearchParams()

  if (view === 'timeseries') {
    params.set('timeGrain', timeGrain || 'Day')
    params.set('$filter', `Date ge ${from} and Date le ${to}`)
    params.set('$orderby', orderBy || 'Date asc')
    params.set('$top', String(top))
    params.set('api-version', USAGE_API_VERSION)
    return `${base}/${datasets.timeseries}?${params.toString()}`
  }

  const effectiveOrderBy = orderBy ?? datasets.defaultSummaryOrderBy
  params.set('$top', String(top))
  if (effectiveOrderBy) params.set('$orderby', effectiveOrderBy)
  params.set('$count', 'true')
  params.set('api-version', USAGE_API_VERSION)

  return `${base}/${datasets.summary}(from=${from},to=${to})?${params.toString()}`
}

export interface UsageFetchResult {
  ok: boolean
  status: number
  payload: unknown
}

export async function fetchUsage(url: string, token: string): Promise<UsageFetchResult> {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })

  const contentType = response.headers.get('content-type') || ''
  const payload = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : await response.text()

  return { ok: response.ok, status: response.status, payload }
}
