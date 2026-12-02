import 'server-only'

import { getLogAnalyticsTokenForUser } from '@/lib/graphClient'
import { resolveAppInsightsResourceFromAppId } from '@/lib/copilotStudioAppInsights'

/**
 * Application Insights telemetry queries, issued through the Azure Monitor Logs
 * **resource-centric** query API.
 *
 * Why not `api.applicationinsights.io`
 * ------------------------------------
 * The data-plane Application Insights API is keyed on the Application ID GUID and
 * authenticates against its own Entra resource (`Application Insights API`,
 * `f5c26e74-f226-4ae8-85f0-b4af0080ac9e`). That resource occupied one of the ten
 * `requiredResourceAccess` slots Entra allows for APIs from other tenants, which
 * forced the Power Platform API to survive only as a fragile standalone consent
 * grant. See `docs/power-platform-api-permissions.md`.
 *
 * Azure Monitor's resource-centric endpoint returns the *same* payload shape but
 * authenticates against `https://api.loganalytics.io`, which the app already
 * declares, so the Application Insights API entry can be dropped entirely.
 *
 * This is also the path Microsoft documents and ships an SDK for
 * (`LogsQueryClient.queryResource` in `@azure/monitor-query-logs`); the ARM proxy
 * at `management.azure.com/<id>/api/query` works but appears on no Azure Monitor
 * query documentation page and has no SDK support.
 *
 * @see https://learn.microsoft.com/en-us/azure/azure-monitor/logs/api/azure-resource-queries
 * @see https://learn.microsoft.com/en-us/azure/azure-monitor/logs/api/overview
 */

const LOG_ANALYTICS_QUERY_HOST = 'https://api.loganalytics.azure.com/v1'

export interface AppInsightsColumn {
  name: string
  type: string
}

export interface AppInsightsTable {
  name?: string
  columns: AppInsightsColumn[]
  rows: unknown[][]
}

export interface AppInsightsQueryResult {
  tables: AppInsightsTable[]
  /**
   * Set when Azure Monitor explicitly reports denied tables. It can return
   * HTTP 200 after filtering inaccessible rows.
   */
  partialAccess?: {
    deniedTables: string[]
  }
}

interface PermissionsBlock {
  resources?: Array<{
    resourceId?: string
    denyTables?: string[]
    dataSources?: string[]
  }>
  dataSources?: Array<{
    resourceId?: string
    denyTables?: string[]
  }>
}

interface LogsQueryPayload {
  tables?: AppInsightsTable[]
  permissions?: PermissionsBlock
}

/**
 * Client-safe explanation for {@link AppInsightsAccessError}. Exported as a
 * constant so routes can return it without reading `.message` off a caught
 * error — the raw-error ratchet cannot prove such a read is safe, and rightly
 * flags it.
 */
export const APP_INSIGHTS_ACCESS_MESSAGE =
  'Azure Monitor reported insufficient access to this Application Insights resource or a linked ' +
  'Log Analytics workspace. Queries run as the signed-in user. Check resource log access, ' +
  'the workspace access control mode, and table permissions. Workspace-level access is needed ' +
  'when the workspace requires workspace permissions; it is not always required for resource-context queries.'

/** Distinguishes a genuine access gap from an ordinary empty result set. */
export class AppInsightsAccessError extends Error {
  readonly status = 403
  readonly resourceId: string
  constructor(resourceId: string) {
    super(APP_INSIGHTS_ACCESS_MESSAGE)
    this.name = 'AppInsightsAccessError'
    this.resourceId = resourceId
  }
}

function collectDeniedTables(permissions: PermissionsBlock | undefined): string[] {
  if (!permissions) return []
  const denied = new Set<string>()
  for (const entry of permissions.resources ?? []) {
    for (const table of entry.denyTables ?? []) denied.add(table)
  }
  for (const entry of permissions.dataSources ?? []) {
    for (const table of entry.denyTables ?? []) denied.add(table)
  }
  return [...denied].sort()
}

/**
 * Resource entries list linked workspaces; the top-level dataSources list
 * identifies readable workspaces. Only a linked workspace missing from that
 * explicit list proves a gap. Missing/empty resource dataSources can also mean
 * no logs and must not be interpreted as an authorization failure.
 */
function hasDeniedDataSource(permissions: PermissionsBlock | undefined): boolean {
  if (!permissions?.dataSources) return false
  const readable = new Set(
    permissions.dataSources.flatMap((entry) => entry.resourceId ? [entry.resourceId.toLowerCase()] : [])
  )
  return (permissions.resources ?? []).some((entry) =>
    (entry.dataSources ?? []).some((id) => !readable.has(id.toLowerCase()))
  )
}

/**
 * Run a KQL query against an Application Insights component addressed by its ARM
 * resource ID.
 *
 * Retries once on a 403 token challenge, matching the behavior the individual
 * routes previously implemented against the Application Insights API.
 */
export async function queryAppInsightsByResourceId(
  resourceId: string,
  query: string,
  timespan?: string,
  options?: { signal?: AbortSignal }
): Promise<AppInsightsQueryResult> {
  if (!resourceId) throw new Error('Missing Application Insights resource ID')
  if (!query?.trim()) throw new Error('Missing KQL query')

  // The resource ID already begins with '/subscriptions/...'.
  const url = `${LOG_ANALYTICS_QUERY_HOST}${resourceId}/query`
  const body = JSON.stringify(timespan ? { query, timespan } : { query })

  const makeRequest = (token: string) =>
    fetch(url, {
      method: 'POST',
      signal: options?.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        // Without this, partial access is indistinguishable from an empty result.
        Prefer: 'include-permissions=true',
      },
      body,
    })

  let res = await makeRequest(await getLogAnalyticsTokenForUser())

  for (let attempt = 0; attempt < 2 && res.status === 403; attempt++) {
    const errBody = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; innererror?: { code?: string } }
    }
    const innerCode = errBody?.error?.innererror?.code ?? ''
    const outerCode = errBody?.error?.code ?? ''
    if (attempt === 0 && (innerCode === 'TokenExpired' || outerCode === 'InvalidTokenError')) {
      res = await makeRequest(await getLogAnalyticsTokenForUser())
    } else if (outerCode === 'InsufficientAccessError' || innerCode === 'AuthorizationFailedError') {
      throw new AppInsightsAccessError(resourceId)
    } else {
      throw new Error(`Application Insights query failed (403): ${JSON.stringify(errBody)}`)
    }
  }

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Application Insights query failed (${res.status}): ${text}`)
  }

  const data = (await res.json()) as LogsQueryPayload

  // Fail rather than publish complete-looking totals if any linked workspace
  // was withheld, even when other workspaces contributed rows.
  if (hasDeniedDataSource(data.permissions)) {
    throw new AppInsightsAccessError(resourceId)
  }

  const deniedTables = collectDeniedTables(data.permissions)

  return {
    tables: data.tables ?? [],
    ...(deniedTables.length ? { partialAccess: { deniedTables } } : {}),
  }
}

/**
 * Convenience wrapper for callers that still hold an Application Insights
 * *Application ID* GUID. Resolves it to an ARM resource ID (cached) and queries
 * resource-centrically.
 */
export async function queryAppInsightsByAppId(
  appId: string,
  query: string,
  timespan?: string
): Promise<AppInsightsQueryResult> {
  const resource = await resolveAppInsightsResourceFromAppId(appId)
  return queryAppInsightsByResourceId(resource.id, query, timespan)
}

/** Flatten a result table into row objects keyed by column name. */
export function toRowObjects(result: AppInsightsQueryResult): Record<string, unknown>[] {
  const table = result.tables[0]
  if (!table) return []
  return table.rows.map((row) => {
    const record: Record<string, unknown> = {}
    table.columns.forEach((column, index) => {
      record[column.name] = row[index]
    })
    return record
  })
}
