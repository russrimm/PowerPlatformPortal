import 'server-only'

import { requireAccountTenantId } from '@/lib/accountTenant'
import {
  AppInsightsAccessError,
  queryAppInsightsByResourceId,
  toRowObjects,
  type AppInsightsQueryResult,
} from '@/lib/appInsightsQuery'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  getAdminCenterTokenForUser,
  getAzureTokenForUser,
  getBapTokenForUser,
  getLogAnalyticsTokenForUser,
  getPowerPlatformTokenForUser,
} from '@/lib/graphClient'
import { fetchJson } from '@/lib/power-platform/drift/collectors/shared'
import { buildTenantApiHost } from '@/lib/power-platform/env-host'

import {
  parseDataExportConnections,
  parseHealthRows,
  toEnvironmentRef,
  type ComponentProbe,
  type DataExportPackage,
  type EnvironmentRef,
} from './discovery'
import { DRILLDOWN_LIMITS, kqlOverviewHealth } from './kql'
import { withConsentDetail } from './consent.server'
import { TIME_RANGES, type ComponentOption, type SourceStatus, type TimeRangeId } from './types'
import { asText, isAppInsightsResourceId, isGuid, resourceNameFromId } from './validation'

/**
 * Network edges of the Environment telemetry feature. Every call uses the
 * signed-in user's delegated token; there is no app-only fallback.
 */

export class TelemetrySourceError extends Error {
  constructor(readonly kind: 'forbidden' | 'unavailable', message: string) {
    super(message)
    this.name = 'TelemetrySourceError'
  }
}

/** Per-query ceiling for Azure Monitor Logs calls. */
export const QUERY_TIMEOUT_MS = 30_000

// ── Environments ────────────────────────────────────────────────────────────

const ENVIRONMENTS_URL =
  'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments' +
  '?api-version=2021-04-01&$expand=properties.linkedEnvironmentMetadata'

export async function listEnvironments(): Promise<EnvironmentRef[]> {
  const token = await withConsentDetail('powerApps', () => getBapTokenForUser())
  const response = await fetchJson<{ value?: unknown[] }>(
    ENVIRONMENTS_URL,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
    'env-telemetry:environments',
  )
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new TelemetrySourceError('forbidden', 'Your account cannot list Power Platform environments.')
    }
    throw new TelemetrySourceError('unavailable', 'The environment list could not be loaded.')
  }
  return (response.data.value ?? []).flatMap((raw) => {
    const ref = toEnvironmentRef(raw)
    return ref ? [ref] : []
  })
}

// ── Data export packages (undocumented admin analytics API) ─────────────────

/**
 * Regional hosts of the admin analytics service behind the Power Platform admin
 * center Data export page, as used by microsoft/terraform-provider-power-platform.
 * Commercial cloud only, which is all this portal supports.
 */
const ANALYTICS_HOSTS: Readonly<Record<string, string>> = {
  US: 'na', CAN: 'can', SAM: 'sam', EMEA: 'emea', OCE: 'oce', PAC: 'apac', JPN: 'jpn', CHE: 'che', CH: 'che',
  FRA: 'fra', UAE: 'uae', GER: 'ger', GBR: 'gbr', IND: 'ind', KOR: 'kor', NOR: 'nor', ZAF: 'zaf', SGP: 'sgp', SWE: 'swe',
}

export type DataExportResult =
  | { status: 'ok'; packages: DataExportPackage[] }
  | { status: Exclude<SourceStatus, 'ok'>; note: string }

const json = (token: string) => ({ headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } })

/**
 * Reads the configured Data export packages. This source is undocumented, so
 * every failure becomes a plain status the page can explain; none is fatal.
 */
export async function fetchDataExportPackages(): Promise<DataExportResult> {
  let analyticsToken: string
  let geo: string
  try {
    const tenantId = await requireAccountTenantId()
    const platformToken = await getPowerPlatformTokenForUser()
    const cluster = await fetchJson<{ geoName?: unknown }>(
      `https://${buildTenantApiHost(tenantId)}/gateway/cluster?api-version=1`,
      json(platformToken),
      'env-telemetry:gateway',
    )
    if (!cluster.ok) {
      return { status: 'unavailable', note: 'The tenant region could not be determined, so Data export packages were not read.' }
    }
    geo = (asText(cluster.data.geoName) ?? '').toUpperCase()
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) {
      return { status: 'unavailable', note: 'A Power Platform API token was not available, so Data export packages were not read.' }
    }
    console.error('[env-telemetry] gateway lookup failed:', error)
    return { status: 'unavailable', note: 'The tenant region could not be determined, so Data export packages were not read.' }
  }

  const prefix = ANALYTICS_HOSTS[geo]
  if (!prefix) {
    return { status: 'unavailable', note: 'The Data export service is not reachable from this portal for the tenant region.' }
  }

  try {
    analyticsToken = await getAdminCenterTokenForUser('adminAnalyticsDefault')
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) {
      return error.consentRequired
        ? {
            status: 'consent_required',
            note:
              'Reading configured Data export packages needs delegated consent for the Power Platform admin analytics ' +
              'service, which this app registration does not have. Destinations are inferred from telemetry instead.',
          }
        : { status: 'unavailable', note: 'A token for the Data export service could not be acquired for this account.' }
    }
    throw error
  }

  const response = await fetchJson<unknown>(
    `https://${prefix}.csanalytics.powerplatform.microsoft.com/api/v2/connections`,
    json(analyticsToken),
    'env-telemetry:data-export',
  )
  if (!response.ok) {
    return {
      status: 'unavailable',
      note:
        response.status === 401 || response.status === 403
          ? 'The Data export service did not accept this account, so destinations are inferred from telemetry instead.'
          : 'The Data export service did not return a result, so destinations are inferred from telemetry instead.',
    }
  }
  return { status: 'ok', packages: parseDataExportConnections(response.data) }
}

// ── Azure Resource Graph ────────────────────────────────────────────────────

const RESOURCE_GRAPH_URL = 'https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2021-03-01'

async function queryResourceGraph(query: string): Promise<Record<string, unknown>[]> {
  const token = await withConsentDetail('arm', () => getAzureTokenForUser())
  const response = await fetchJson<{ data?: Record<string, unknown>[] }>(
    RESOURCE_GRAPH_URL,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      // An empty list means every subscription the signed-in user can read.
      body: JSON.stringify({ query, subscriptions: [] }),
    },
    'env-telemetry:resource-graph',
  )
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new TelemetrySourceError('forbidden', 'Azure Resource Graph did not accept this account. Reader access to a subscription is required.')
    }
    throw new TelemetrySourceError('unavailable', 'Azure Resource Graph could not be queried.')
  }
  return response.data.data ?? []
}

/** Application Insights components visible to the signed-in user, capped at `limit`. */
export async function listComponents(limit: number): Promise<{ components: ComponentOption[]; truncated: boolean }> {
  const rows = await queryResourceGraph(
    "Resources | where type =~ 'microsoft.insights/components' " +
    '| project id, name, resourceGroup, subscriptionId, location | order by name asc ' +
    `| take ${Math.floor(limit) + 1}`,
  )
  const components = rows.flatMap((row): ComponentOption[] => {
    const id = asText(row.id)
    if (!isAppInsightsResourceId(id)) return []
    return [{
      resourceId: id,
      name: asText(row.name) ?? resourceNameFromId(id),
      resourceGroup: asText(row.resourceGroup) ?? '',
      subscriptionId: asText(row.subscriptionId) ?? '',
      location: asText(row.location),
    }]
  })
  return { components: components.slice(0, limit), truncated: rows.length > limit }
}

/** Resolves a component by instrumentation key; null when the signed-in user cannot see it. */
export async function resolveByInstrumentationKey(
  instrumentationKey: string,
): Promise<{ resourceId: string; name: string } | null> {
  if (!isGuid(instrumentationKey)) return null
  const rows = await queryResourceGraph(
    "Resources | where type =~ 'microsoft.insights/components' " +
    `| where tostring(properties.InstrumentationKey) =~ '${instrumentationKey.toLowerCase()}' ` +
    '| project id, name | take 1',
  )
  const id = asText(rows[0]?.id)
  return isAppInsightsResourceId(id) ? { resourceId: id, name: asText(rows[0]?.name) ?? resourceNameFromId(id) } : null
}

/** Rows read back when matching agent connection strings; each agent names at most one component. */
const COMPONENT_KEY_MATCH_LIMIT = 200

/** A component and the identifiers an agent's connection string can name. Server-side only: never sent to a browser. */
export interface ComponentKeyMatch {
  resourceId: string
  name: string
  instrumentationKey: string
  applicationId: string
}

/**
 * Components whose instrumentation key or application ID is in the given lists,
 * as far as the signed-in user's Azure RBAC lets Resource Graph show them. Only
 * GUIDs reach the query, so nothing from a connection string is spliced as text.
 */
export async function resolveComponentsByKeys(keys: {
  instrumentationKeys: readonly string[]
  applicationIds: readonly string[]
}): Promise<ComponentKeyMatch[]> {
  const unique = (values: readonly string[]) => [...new Set(values.filter(isGuid).map((value) => value.toLowerCase()))]
  const instrumentationKeys = unique(keys.instrumentationKeys)
  const applicationIds = unique(keys.applicationIds)
  if (!instrumentationKeys.length && !applicationIds.length) return []

  const list = (values: string[]) => values.map((value) => `'${value}'`).join(', ')
  const conditions = [
    ...(instrumentationKeys.length ? [`tostring(properties.InstrumentationKey) in~ (${list(instrumentationKeys)})`] : []),
    ...(applicationIds.length ? [`tostring(properties.AppId) in~ (${list(applicationIds)})`] : []),
  ]
  const rows = await queryResourceGraph(
    "Resources | where type =~ 'microsoft.insights/components' " +
    `| where ${conditions.join(' or ')} ` +
    '| project id, name, ikey = tostring(properties.InstrumentationKey), appId = tostring(properties.AppId) ' +
    `| take ${COMPONENT_KEY_MATCH_LIMIT}`,
  )
  return rows.flatMap((row): ComponentKeyMatch[] => {
    const id = asText(row.id)
    if (!isAppInsightsResourceId(id)) return []
    return [{
      resourceId: id,
      name: asText(row.name) ?? resourceNameFromId(id),
      instrumentationKey: (asText(row.ikey) ?? '').toLowerCase(),
      applicationId: (asText(row.appId) ?? '').toLowerCase(),
    }]
  })
}

// ── Azure Monitor Logs ──────────────────────────────────────────────────────

/** Runs one fixed-catalog query as the signed-in user, with a hard timeout. */
export async function runQuery(resourceId: string, kql: string, range: TimeRangeId): Promise<AppInsightsQueryResult> {
  if (!isAppInsightsResourceId(resourceId)) throw new Error('Not an Application Insights resource ID')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), QUERY_TIMEOUT_MS)
  try {
    return await withConsentDetail('logAnalytics', () =>
      queryAppInsightsByResourceId(resourceId, kql, TIME_RANGES[range].timespan, { signal: controller.signal }),
    )
  } finally {
    clearTimeout(timer)
  }
}

/** Probes one component. Access gaps and outages become statuses; a consent failure still throws. */
export async function probeComponent(
  component: { resourceId: string; name: string },
  range: TimeRangeId,
): Promise<ComponentProbe> {
  const base = { resourceId: component.resourceId, name: component.name, rows: [], truncated: false, deniedTables: [] }
  try {
    const result = await runQuery(component.resourceId, kqlOverviewHealth(range), range)
    const rows = toRowObjects(result)
    return {
      ...base,
      status: 'ok',
      rows: parseHealthRows(rows.slice(0, DRILLDOWN_LIMITS.overviewRows)),
      truncated: rows.length > DRILLDOWN_LIMITS.overviewRows,
      deniedTables: result.partialAccess?.deniedTables ?? [],
    }
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) throw error
    if (error instanceof AppInsightsAccessError) return { ...base, status: 'no_access' }
    console.error('[env-telemetry] component probe failed:', error)
    return { ...base, status: 'unavailable' }
  }
}

/** Log Analytics token check used to fail fast on a consent gap before fanning out. */
export async function assertLogAnalyticsAccessToken(): Promise<void> {
  await withConsentDetail('logAnalytics', () => getLogAnalyticsTokenForUser())
}
