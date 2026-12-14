/**
 * Power Platform tenant usage API.
 *
 * Proxies the PPAC "Usage" datasets for Power Apps, Power Automate, and
 * Microsoft Copilot Studio from the tenant-scoped Power Platform host.
 *
 * GET /api/power-platform/usage
 *   ?workload=powerApps|powerAutomate|copilotStudio
 *   &view=summary|timeseries
 *   &from=YYYY-MM-DD&to=YYYY-MM-DD
 *   [&top=50][&orderby=ActiveUsers desc][&timeGrain=Day|Week|Month][&refresh=true]
 *
 * For `workload=powerAutomate&view=summary` the response adds `owners` when the caller has
 * `portal.read`: the owner of each flow in the rows, resolved from Power Platform inventory and
 * Microsoft Graph (see `@/lib/power-platform/usageFlowOwners.server`). `refresh=true` drops the
 * caller's cached lookup.
 *
 * Upstream shapes (captured from PPAC):
 *   GET https://{tenantHost}/usage/PowerAppsUsage(from=2026-07-08,to=2026-08-05)
 *       ?$top=50&$orderby=ActiveUsers desc&$count=true&api-version=1
 *   GET https://{tenantHost}/usage/CopilotStudioUsage(from=...,to=...)
 *       ?$top=50&$orderby=ActiveSessions desc&$count=true&api-version=1
 *   GET https://{tenantHost}/usage/CopilotStudioTimeSeries
 *       ?timeGrain=Day&$filter=Date ge ... and Date le ...&$orderby=Date asc
 *       &$top=50&api-version=1
 *
 * Requires Power Platform Administrator (or Global Administrator) on the
 * signed-in user; the delegated token carries that authorization upstream.
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { verifyAuth, UNAUTHORIZED_RESPONSE, hasPermissionForSession } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { loadUsageFlowOwners } from '@/lib/power-platform/usageFlowOwners.server'
import {
  buildUsageUrl,
  fetchUsage,
  getPowerPlatformTokenForUser,
  USAGE_DATASETS,
  type UsageView,
  type UsageWorkload,
} from './_shared'

export const runtime = 'nodejs'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Map an upstream usage failure to a client-safe response. The upstream body is
 * never forwarded. A 401 from Power Platform is a denial, not an expired portal
 * session, so it is returned as 403: the browser fetcher would otherwise treat
 * it as a session failure and start a token refresh or sign-out.
 */
function usageFailure(upstreamStatus: number): { status: number; error: string } {
  if (upstreamStatus === 401 || upstreamStatus === 403) {
    return {
      status: 403,
      error: 'Power Platform denied access to the usage data. This report requires the Power Platform Administrator or Global Administrator role.',
    }
  }
  if (upstreamStatus === 404) return { status: 404, error: 'This usage dataset is not available in this tenant.' }
  if (upstreamStatus === 429) {
    return { status: 429, error: 'Power Platform is throttling usage requests. Wait a moment and try again.' }
  }
  if (upstreamStatus >= 400 && upstreamStatus < 500) {
    return { status: 400, error: 'Power Platform rejected the usage query.' }
  }
  return { status: 502, error: 'Power Platform could not return usage data. Try again later.' }
}

function usageFailureResponse(
  upstreamStatus: number,
  context: { workload: string; view: string; dataset: string }
): NextResponse {
  const { status, error } = usageFailure(upstreamStatus)
  return NextResponse.json({ error, upstreamStatus, ...context }, { status })
}

const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date in YYYY-MM-DD format')

// $orderby is forwarded verbatim to the upstream OData service, so restrict it
// to `Field [asc|desc]` (optionally comma-separated) to avoid injection.
const OrderBy = z
  .string()
  .trim()
  .max(200)
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*(\s+(asc|desc))?(\s*,\s*[A-Za-z_][A-Za-z0-9_]*(\s+(asc|desc))?)*$/,
    'Invalid $orderby expression'
  )

const QuerySchema = z
  .object({
    workload: z.enum(['powerApps', 'powerAutomate', 'copilotStudio']),
    view: z.enum(['summary', 'timeseries']).default('summary'),
    from: IsoDate,
    to: IsoDate,
    top: z.coerce.number().int().min(1).max(500).default(50),
    orderby: OrderBy.optional(),
    timeGrain: z.enum(['Day', 'Week', 'Month']).default('Day'),
    refresh: z.enum(['true', 'false']).optional(),
  })
  .refine((v) => v.from <= v.to, {
    message: '`from` must be on or before `to`',
    path: ['from'],
  })

export async function GET(request: NextRequest) {
  // Verify authentication FIRST — before parsing input or calling upstream.
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(request.url)
  const parsed = QuerySchema.safeParse({
    workload: searchParams.get('workload') ?? undefined,
    view: searchParams.get('view') ?? undefined,
    from: searchParams.get('from') ?? undefined,
    to: searchParams.get('to') ?? undefined,
    top: searchParams.get('top') ?? undefined,
    orderby: searchParams.get('orderby') ?? undefined,
    timeGrain: searchParams.get('timeGrain') ?? undefined,
    refresh: searchParams.get('refresh') ?? undefined,
  })

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid query parameters', details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const { workload, view, from, to, top, orderby, timeGrain, refresh } = parsed.data

  try {
    const token = await getPowerPlatformTokenForUser()
    const url = await buildUsageUrl({
      workload: workload as UsageWorkload,
      view: view as UsageView,
      from,
      to,
      top,
      orderBy: orderby,
      timeGrain,
    })

    const { ok, status, payload } = await fetchUsage(url, token)

    if (!ok) {
      logger.warn('[PP Usage API] Upstream rejected the usage request', { status, workload, view })
      return usageFailureResponse(status, {
        workload,
        view,
        dataset: USAGE_DATASETS[workload as UsageWorkload][view as UsageView],
      })
    }

    const record = isRecord(payload) ? payload : null
    if (!record || !Array.isArray(record.value)) {
      // A 2xx without an OData `value` array is not an empty result.
      logger.warn('[PP Usage API] Upstream returned an unexpected usage payload', { workload, view })
      return usageFailureResponse(502, {
        workload,
        view,
        dataset: USAGE_DATASETS[workload as UsageWorkload][view as UsageView],
      })
    }
    const value = record.value as unknown[]

    // The usage dataset names a flow by ID only. A lookup problem is reported in `owners`, never as
    // a failure of the usage rows themselves, so a degraded owner column cannot hide the usage data.
    const owners =
      workload === 'powerAutomate' && view === 'summary' && hasPermissionForSession(session, 'portal.read')
        ? await loadUsageFlowOwners({
            rows: value.filter(isRecord),
            powerPlatformToken: token,
            session,
            forceRefresh: refresh === 'true',
          })
        : null

    return NextResponse.json({
      workload,
      view,
      dataset: USAGE_DATASETS[workload as UsageWorkload][view as UsageView],
      from,
      to,
      timeGrain: view === 'timeseries' ? timeGrain : undefined,
      // Null when the service omits `@odata.count`; the row count of one page is not a total.
      count: typeof record['@odata.count'] === 'number' ? record['@odata.count'] : null,
      value,
      ...(owners ? { owners } : {}),
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to retrieve Power Platform usage',
      status: 500,
      logPrefix: 'PP Usage API',
    })
  }
}
