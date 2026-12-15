/**
 * Resource + policy collection for DLP impact analysis.
 *
 * Everything here talks to first-party admin APIs with delegated tokens. There
 * is deliberately no Dataverse dependency for apps and flows: the Power Apps and
 * Power Automate admin APIs already return connection references, so the portal
 * does not need an application user with System Administrator in every
 * environment just to produce a read-only report.
 *
 * Upstream calls:
 *   BAP    GET /providers/PowerPlatform.Governance/v1/policies
 *   BAP    GET /providers/PowerPlatform.Governance/v1/policies/{policyName}
 *   BAP    GET /providers/PowerPlatform.Governance/v1/tenants/{tenantId}/policies/{p}/policyconnectorconfigurations
 *   BAP    GET /providers/PowerPlatform.Governance/v1/tenants/{tenantId}/policies/{p}/exemptResources
 *   BAP    GET /providers/Microsoft.BusinessAppPlatform/scopes/admin/environments
 *   PowerApps GET /providers/Microsoft.PowerApps/scopes/admin/environments/{env}/apps
 *   Flow      GET /providers/Microsoft.ProcessSimple/scopes/admin/environments/{env}/v2/flows
 *   Flow      GET /providers/Microsoft.ProcessSimple/scopes/admin/environments/{env}/flows/{flow}
 *   PP API    GET /governance/ruleBasedPolicies/environments/{env}/assignments
 *   PP API    GET /governance/ruleBasedPolicies/{policyId}
 */

import 'server-only'

import { getBapTokenForUser, getDataverseTokenForUser, getPowerAppsTokenForUser } from '@/lib/graphClient'
import { fetchODataJson, walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import { logger } from '@/lib/logger'

import { parseConnectionRefs } from './agent-connection-refs'
import {
  connectorKey,
  type AcpAllowedConnector,
  type AcpContext,
  type GovernedResource,
  type RawConnectorConfigurations,
  type RawDlpPolicy,
  type RawExemptResource,
  type ResourceConnector,
} from './dlp-impact'

const BAP_BASE = 'https://api.bap.microsoft.com'
const POWERAPPS_BASE = 'https://api.powerapps.com'
const FLOW_BASE = 'https://api.flow.microsoft.com'
const PP_API_BASE = 'https://api.powerplatform.com'

const BAP_ENV_API_VERSION = '2021-04-01'
const ADMIN_API_VERSION = '2016-11-01'
const PP_API_VERSION = '2024-10-01'

const REQUEST_TIMEOUT_MS = 30_000
const DETAIL_CONCURRENCY = 6

/** Per-environment ceiling on flow detail fetches, so one large environment cannot stall the report. */
export const FLOW_DETAIL_LIMIT = 400

class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'UpstreamError'
  }
}

async function getJson<T>(url: string, token: string): Promise<T> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new UpstreamError(
      `${response.status} for ${new URL(url).pathname}${detail ? `: ${detail.substring(0, 300)}` : ''}`,
      response.status
    )
  }
  if (response.status === 204) return {} as T
  return (await response.json()) as T
}

/** Follows `nextLink` so a large environment is not silently truncated to page 1. */
async function getAllPages<T>(url: string, token: string, maxPages = 25): Promise<T[]> {
  const walk = await walkODataPages<T>({
    initialUrl: url,
    maxPages,
    label: 'dlp-impact',
    fetchPage: (pageUrl) =>
      fetchODataJson<ODataPage<T>>(pageUrl, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        timeoutMs: REQUEST_TIMEOUT_MS,
        errorFactory: (status, detail) =>
          new UpstreamError(
            `${status} for ${new URL(pageUrl).pathname}${detail ? `: ${detail.substring(0, 300)}` : ''}`,
            status
          ),
      }),
  })
  if (walk.stopReason === 'page_cap') {
    logger.warn(`[dlp-impact] Stopped after ${maxPages} pages for ${new URL(url).pathname}; the list is partial`)
  }
  return walk.items
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  for (let index = 0; index < items.length; index += limit) {
    const slice = items.slice(index, index + limit)
    results.push(...(await Promise.all(slice.map(worker))))
  }
  return results
}

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

export async function fetchDlpPolicies(): Promise<RawDlpPolicy[]> {
  const token = await getBapTokenForUser()
  const body = await getJson<{ value?: RawDlpPolicy[] }>(
    `${BAP_BASE}/providers/PowerPlatform.Governance/v1/policies?$top=100`,
    token
  )
  return body.value ?? []
}

export async function fetchDlpPolicy(policyName: string): Promise<RawDlpPolicy> {
  const token = await getBapTokenForUser()
  return getJson<RawDlpPolicy>(
    `${BAP_BASE}/providers/PowerPlatform.Governance/v1/policies/${encodeURIComponent(policyName)}`,
    token
  )
}

/**
 * Policies with no action/endpoint rules answer 404 rather than an empty body,
 * which is a normal state and must not surface as a failure.
 */
export async function fetchConnectorConfigurations(
  tenantId: string,
  policyName: string
): Promise<RawConnectorConfigurations | null> {
  const token = await getBapTokenForUser()
  try {
    return await getJson<RawConnectorConfigurations>(
      `${BAP_BASE}/providers/PowerPlatform.Governance/v1/tenants/${encodeURIComponent(tenantId)}/policies/${encodeURIComponent(policyName)}/policyconnectorconfigurations?api-version=${ADMIN_API_VERSION}`,
      token
    )
  } catch (error) {
    if (error instanceof UpstreamError && error.status === 404) return null
    throw error
  }
}

/** Same 404-means-empty behavior as connector configurations. */
export async function fetchExemptResources(
  tenantId: string,
  policyName: string
): Promise<RawExemptResource[]> {
  const token = await getBapTokenForUser()
  try {
    const body = await getJson<{ value?: RawExemptResource[] } | RawExemptResource[]>(
      `${BAP_BASE}/providers/PowerPlatform.Governance/v1/tenants/${encodeURIComponent(tenantId)}/policies/${encodeURIComponent(policyName)}/exemptResources?api-version=${ADMIN_API_VERSION}`,
      token
    )
    if (Array.isArray(body)) return body
    return body.value ?? []
  } catch (error) {
    if (error instanceof UpstreamError && error.status === 404) return []
    throw error
  }
}

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

export interface EnvironmentSummary {
  id: string
  displayName: string
  sku?: string
  /** Dataverse org URL, when the environment has a database. Required for agents. */
  instanceUrl?: string
}

export async function fetchEnvironments(): Promise<EnvironmentSummary[]> {
  const token = await getBapTokenForUser()
  const items = await getAllPages<{
    name?: string
    properties?: {
      displayName?: string
      environmentSku?: string
      linkedEnvironmentMetadata?: { instanceUrl?: string }
    }
  }>(
    `${BAP_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${BAP_ENV_API_VERSION}&$expand=properties.linkedEnvironmentMetadata`,
    token
  )
  return items
    .filter(
      (
        item
      ): item is {
        name: string
        properties?: {
          displayName?: string
          environmentSku?: string
          linkedEnvironmentMetadata?: { instanceUrl?: string }
        }
      } => typeof item.name === 'string' && item.name.length > 0
    )
    .map((item) => ({
      id: item.name,
      displayName: item.properties?.displayName ?? item.name,
      sku: item.properties?.environmentSku,
      instanceUrl: item.properties?.linkedEnvironmentMetadata?.instanceUrl?.replace(/\/+$/, ''),
    }))
}

// ---------------------------------------------------------------------------
// Connection reference extraction
// ---------------------------------------------------------------------------

interface ConnectionReferenceLike {
  id?: string
  apiId?: string
  api?: { id?: string; name?: string }
  displayName?: string
  connectionName?: string
  tier?: string
  swaggerOperationId?: string
}

/**
 * Both admin APIs return `properties.connectionReferences` as an object keyed by
 * connection (apps) or connector name (flows). The connector id lives at `id`,
 * `apiId` or `api.id` depending on the surface and vintage.
 */
function connectorsFromConnectionReferences(value: unknown): ResourceConnector[] {
  if (!value || typeof value !== 'object') return []
  const entries = Array.isArray(value)
    ? (value as ConnectionReferenceLike[])
    : Object.values(value as Record<string, ConnectionReferenceLike>)

  const byKey = new Map<string, ResourceConnector>()
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const id = entry.id ?? entry.apiId ?? entry.api?.id ?? entry.api?.name
    if (typeof id !== 'string' || !id) continue
    const key = connectorKey(id)
    if (!key || byKey.has(key)) continue
    byKey.set(key, {
      id,
      displayName: entry.displayName,
    })
  }
  return [...byKey.values()]
}

interface DefinitionSummaryOperation {
  type?: string
  kind?: string
  swaggerOperationId?: string
  operationId?: string
  api?: { id?: string; name?: string }
}

/**
 * `definitionSummary.operations[]` names the connector *and* the operation for
 * each step, which is what connector action control is evaluated against.
 */
function mergeDefinitionSummary(
  connectors: ResourceConnector[],
  operations: DefinitionSummaryOperation[] | undefined
): ResourceConnector[] {
  if (!operations?.length) return connectors

  const byKey = new Map(connectors.map((connector) => [connectorKey(connector.id), connector]))

  for (const operation of operations) {
    const apiId = operation.api?.id ?? operation.api?.name
    if (typeof apiId !== 'string' || !apiId) continue
    const key = connectorKey(apiId)
    if (!key) continue

    let connector = byKey.get(key)
    if (!connector) {
      connector = { id: apiId }
      byKey.set(key, connector)
    }

    const actionId = operation.swaggerOperationId ?? operation.operationId
    if (actionId) {
      connector.actions = [...new Set([...(connector.actions ?? []), actionId])]
    }
  }

  return [...byKey.values()]
}

const ENDPOINT_FIELD_PATTERN =
  /"(?:uri|url|host|server|serverName|databaseName|address|siteUrl)"\s*:\s*"([^"@{}\s]+)"/gi
const ABSOLUTE_URL_PATTERN = /https?:\/\/[^\s"'<>\\]+/gi

/**
 * Best-effort static endpoint extraction for endpoint filtering. Endpoints built
 * from expressions or runtime variables are not knowable here, so a clean result
 * means "nothing provably denied", never "no endpoints used".
 */
function extractEndpoints(definition: unknown): string[] {
  if (!definition) return []
  let serialized: string
  try {
    serialized = typeof definition === 'string' ? definition : JSON.stringify(definition)
  } catch {
    return []
  }
  if (!serialized) return []

  const found = new Set<string>()
  for (const match of serialized.matchAll(ENDPOINT_FIELD_PATTERN)) {
    if (match[1]) found.add(match[1].replace(/\/+$/, ''))
  }
  for (const match of serialized.matchAll(ABSOLUTE_URL_PATTERN)) {
    if (match[0]) found.add(match[0].replace(/\/+$/, ''))
  }
  return [...found].slice(0, 50)
}

// ---------------------------------------------------------------------------
// Canvas apps
// ---------------------------------------------------------------------------

interface AdminApp {
  name?: string
  /** Top-level kind from the admin app list, such as CodeApp, CustomCanvasPage, or AppComponentLibrary. */
  appType?: string
  properties?: {
    displayName?: string
    owner?: { displayName?: string; email?: string; userPrincipalName?: string }
    connectionReferences?: unknown
    lifecycleState?: string
  }
}

/**
 * Apps from the classic Power Apps admin list: canvas apps and code apps. Model-driven apps and the
 * managed and App Builder apps in Copilot managed runtime are not returned by this list.
 */
export async function fetchCanvasApps(
  environment: EnvironmentSummary,
  token: string
): Promise<GovernedResource[]> {
  const url = `${POWERAPPS_BASE}/providers/Microsoft.PowerApps/scopes/admin/environments/${encodeURIComponent(environment.id)}/apps?api-version=${ADMIN_API_VERSION}`
  const apps = await getAllPages<AdminApp>(url, token)

  return apps
    .filter((app): app is AdminApp & { name: string } => typeof app.name === 'string' && !!app.name)
    .map((app) => ({
      id: app.name,
      name: app.properties?.displayName ?? app.name,
      type: app.appType === 'CodeApp' ? ('CodeApp' as const) : ('CanvasApp' as const),
      environmentId: environment.id,
      environmentName: environment.displayName,
      owner:
        app.properties?.owner?.email ??
        app.properties?.owner?.userPrincipalName ??
        app.properties?.owner?.displayName,
      state: app.properties?.lifecycleState,
      connectors: connectorsFromConnectionReferences(app.properties?.connectionReferences),
    }))
}

// ---------------------------------------------------------------------------
// Cloud flows
// ---------------------------------------------------------------------------

interface AdminFlow {
  name?: string
  properties?: {
    displayName?: string
    state?: string
    creator?: { userId?: string; email?: string; userPrincipalName?: string }
    connectionReferences?: unknown
    definitionSummary?: { operations?: DefinitionSummaryOperation[] }
    definition?: unknown
    flowFailureAlertSubscribed?: boolean
  }
}

function flowToResource(flow: AdminFlow & { name: string }, environment: EnvironmentSummary): GovernedResource {
  let connectors = connectorsFromConnectionReferences(flow.properties?.connectionReferences)
  connectors = mergeDefinitionSummary(connectors, flow.properties?.definitionSummary?.operations)

  const endpoints = extractEndpoints(flow.properties?.definition)
  if (endpoints.length > 0) {
    connectors = connectors.map((connector) => ({ ...connector, endpoints }))
  }

  return {
    id: flow.name,
    name: flow.properties?.displayName ?? flow.name,
    type: 'Flow',
    environmentId: environment.id,
    environmentName: environment.displayName,
    owner: flow.properties?.creator?.email ?? flow.properties?.creator?.userPrincipalName,
    state: flow.properties?.state,
    connectors,
  }
}

/**
 * The v2 list returns flow summaries; connection references only come back on
 * the single-flow GET. Detail is fetched only for flows whose list entry did not
 * already carry connectors, which keeps the call count proportional to the flows
 * we actually cannot classify.
 *
 * Solution-aware cloud flows are included in this list by default, so there is
 * no need to read the Dataverse `workflow` table to see them.
 */
export async function fetchCloudFlows(
  environment: EnvironmentSummary,
  token: string
): Promise<{ resources: GovernedResource[]; truncated: boolean }> {
  const listUrl = `${FLOW_BASE}/providers/Microsoft.ProcessSimple/scopes/admin/environments/${encodeURIComponent(environment.id)}/v2/flows?api-version=${ADMIN_API_VERSION}`
  const listed = await getAllPages<AdminFlow>(listUrl, token)

  const named = listed.filter(
    (flow): flow is AdminFlow & { name: string } => typeof flow.name === 'string' && !!flow.name
  )

  const resolved: GovernedResource[] = []
  const needDetail: Array<AdminFlow & { name: string }> = []

  for (const flow of named) {
    const resource = flowToResource(flow, environment)
    if (resource.connectors.length > 0) resolved.push(resource)
    else needDetail.push(flow)
  }

  const truncated = needDetail.length > FLOW_DETAIL_LIMIT
  const toFetch = truncated ? needDetail.slice(0, FLOW_DETAIL_LIMIT) : needDetail

  const detailed = await mapWithConcurrency(toFetch, DETAIL_CONCURRENCY, async (flow) => {
    try {
      const detail = await getJson<AdminFlow>(
        `${FLOW_BASE}/providers/Microsoft.ProcessSimple/scopes/admin/environments/${encodeURIComponent(environment.id)}/flows/${encodeURIComponent(flow.name)}?api-version=${ADMIN_API_VERSION}`,
        token
      )
      return flowToResource({ ...detail, name: flow.name }, environment)
    } catch {
      // A flow whose detail cannot be read is still reported, with no connectors,
      // so it shows up as "not analyzable" rather than silently disappearing.
      return flowToResource(flow, environment)
    }
  })

  if (truncated) {
    for (const flow of needDetail.slice(FLOW_DETAIL_LIMIT)) {
      resolved.push(flowToResource(flow, environment))
    }
  }

  return { resources: [...resolved, ...detailed], truncated }
}

// ---------------------------------------------------------------------------
// Advanced connector policies
// ---------------------------------------------------------------------------

interface RuleSet {
  id?: string
  inputs?: Record<string, unknown>
}

function pick(record: Record<string, unknown>, ...names: string[]): unknown {
  const lowered = new Map(Object.keys(record).map((key) => [key.toLowerCase(), key]))
  for (const name of names) {
    const actual = lowered.get(name.toLowerCase())
    if (actual !== undefined && record[actual] !== undefined) return record[actual]
  }
  return undefined
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

/**
 * Parses the documented ACP shape rather than regex-scanning the serialized
 * policy: `ruleSets[id === 'ConnectorManagement'].inputs.AllowedConnectorList[]`,
 * where each entry has `AllowedConnector`, `AllowedActionsMode` and optionally
 * `AllowedActions`.
 */
function parseAllowedConnectors(ruleSets: RuleSet[]): AcpAllowedConnector[] {
  const ruleSet = ruleSets.find((set) => set.id?.toLowerCase() === 'connectormanagement')
  if (!ruleSet) return []

  const list = pick(ruleSet.inputs ?? {}, 'AllowedConnectorList')
  if (!Array.isArray(list)) return []

  const connectors: AcpAllowedConnector[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const connectorId = pick(record, 'AllowedConnector', 'connectorId', 'id')
    if (typeof connectorId !== 'string' || !connectorId) continue
    const actionsMode = pick(record, 'AllowedActionsMode')
    connectors.push({
      connectorId,
      connectorName: connectorKey(connectorId),
      actionsMode: typeof actionsMode === 'string' ? actionsMode : 'AllAllowed',
      allowedActions: asStringArray(pick(record, 'AllowedActions')),
    })
  }
  return connectors
}

/**
 * The REST reference does not document a field for the ACP enforcement mode
 * (mixed vs ACP-only), so we read the most plausible candidates defensively and
 * fall back to `Mixed`, which is the documented default and the safer assumption:
 * under Mixed the classic policy verdict is still enforced.
 */
function readEnforcementMode(policy: Record<string, unknown>): 'Mixed' | 'AcpOnly' {
  const raw = pick(policy, 'enforcementMode', 'mode', 'policyMode', 'evaluationMode')
  if (typeof raw === 'string' && /acponly|acp_only|acp-only/i.test(raw)) return 'AcpOnly'
  return 'Mixed'
}

export async function fetchAcpForEnvironment(
  environmentId: string,
  token: string
): Promise<AcpContext> {
  const empty: AcpContext = {
    assigned: false,
    enforcementMode: 'Mixed',
    allowedConnectors: [],
    policyIds: [],
  }

  let assignments: Array<{ policyId?: string; id?: string }> = []
  try {
    const body = await getJson<{ value?: Array<{ policyId?: string; id?: string }> }>(
      `${PP_API_BASE}/governance/ruleBasedPolicies/environments/${encodeURIComponent(environmentId)}/assignments?includeRuleSetCounts=true&api-version=${PP_API_VERSION}`,
      token
    )
    assignments = body.value ?? []
  } catch (error) {
    if (error instanceof UpstreamError && (error.status === 404 || error.status === 403)) return empty
    throw error
  }

  const policyIds = [
    ...new Set(
      assignments
        .map((assignment) => assignment.policyId ?? assignment.id)
        .filter((id): id is string => typeof id === 'string' && !!id)
    ),
  ]
  if (policyIds.length === 0) return empty

  const allowedByKey = new Map<string, AcpAllowedConnector>()
  let enforcementMode: 'Mixed' | 'AcpOnly' = 'Mixed'
  let isAcp = false

  for (const policyId of policyIds) {
    try {
      const policy = await getJson<Record<string, unknown> & { ruleSets?: RuleSet[] }>(
        `${PP_API_BASE}/governance/ruleBasedPolicies/${encodeURIComponent(policyId)}?api-version=${PP_API_VERSION}`,
        token
      )
      const connectors = parseAllowedConnectors(policy.ruleSets ?? [])
      if (connectors.length > 0) isAcp = true
      for (const connector of connectors) {
        if (!allowedByKey.has(connector.connectorName)) {
          allowedByKey.set(connector.connectorName, connector)
        }
      }
      if (readEnforcementMode(policy) === 'AcpOnly') enforcementMode = 'AcpOnly'
    } catch {
      // A policy we cannot read must not turn into a default-deny verdict against
      // every connector in the environment, so it is skipped rather than assumed.
      continue
    }
  }

  if (!isAcp) return { ...empty, policyIds }

  return {
    assigned: true,
    enforcementMode,
    allowedConnectors: [...allowedByKey.values()],
    policyIds,
  }
}

// ---------------------------------------------------------------------------
// Connector catalog (certified-connector detection for ACP scoping)
// ---------------------------------------------------------------------------

export async function fetchCertifiedConnectorKeys(): Promise<Set<string>> {
  const token = await getPowerAppsTokenForUser()
  const params = new URLSearchParams({
    'api-version': ADMIN_API_VERSION,
    showApisWithToS: 'true',
    hideDlpExemptApis: 'false',
  })
  const keys = new Set<string>()
  try {
    const body = await getJson<{ value?: Array<{ name?: string; id?: string }> }>(
      `${POWERAPPS_BASE}/providers/Microsoft.PowerApps/scopes/admin/apis?${params}`,
      token
    )
    for (const connector of body.value ?? []) {
      const key = connectorKey(connector.id ?? connector.name ?? '')
      if (key) keys.add(key)
    }
  } catch {
    // Catalog is an optimization: without it every `shared_` connector is treated
    // as certified, which is the pre-existing behavior.
    return keys
  }
  return keys
}

// ---------------------------------------------------------------------------
// Copilot Studio agents (the one resource type that needs Dataverse)
// ---------------------------------------------------------------------------

interface DataverseBot {
  botid?: string
  name?: string
  statecode?: number
}

interface DataverseBotComponent {
  botcomponentid?: string
  data?: string | null
  content?: string | null
}

interface DataverseConnectionReference {
  connectionreferenceid?: string
  connectionreferencelogicalname?: string
  connectionreferencedisplayname?: string | null
  connectorid?: string | null
}

async function dataverseGetAll<T>(
  base: string,
  token: string,
  entitySet: string,
  select: string[],
  filter?: string
): Promise<T[]> {
  const params = new URLSearchParams()
  if (select.length) params.set('$select', select.join(','))
  if (filter) params.set('$filter', filter)

  const initialUrl = `${base}/api/data/v9.2/${entitySet}?${params.toString()}`

  const walk = await walkODataPages<T>({
    initialUrl,
    pathPrefix: '/api/data/',
    maxPages: 25,
    label: `dlp-impact:${entitySet}`,
    fetchPage: (url) =>
      fetchODataJson<ODataPage<T>>(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        // The Dataverse Web API has no $skip; paging is Prefer + @odata.nextLink.
        Prefer: 'odata.maxpagesize=5000',
      },
      timeoutMs: REQUEST_TIMEOUT_MS,
      errorFactory: (status, detail) =>
        new UpstreamError(
          `Dataverse ${entitySet} ${status}${detail ? `: ${detail.substring(0, 300)}` : ''}`,
          status
        ),
      }),
  })
  if (walk.stopReason === 'page_cap') {
    logger.warn(`[dlp-impact] Stopped after 25 pages for Dataverse ${entitySet}; the list is partial`)
  }
  return walk.items
}

/**
 * Copilot Studio agents and the connectors they reference.
 *
 * Unlike apps and flows there is no admin API for this, so it reads Dataverse
 * with a **delegated** token: the caller's own security roles apply, and the
 * portal never needs an application user with System Administrator in the org.
 *
 * Only active agents (`statecode eq 0`) are analyzed.
 */
export async function fetchAgents(environment: EnvironmentSummary): Promise<GovernedResource[]> {
  if (!environment.instanceUrl) return []

  const base = environment.instanceUrl.replace(/\/+$/, '')
  const token = await getDataverseTokenForUser(base)

  const [bots, connectionReferences] = await Promise.all([
    dataverseGetAll<DataverseBot>(base, token, 'bots', ['botid', 'name', 'statecode'], 'statecode eq 0'),
    dataverseGetAll<DataverseConnectionReference>(base, token, 'connectionreferences', [
      'connectionreferenceid',
      'connectionreferencelogicalname',
      'connectionreferencedisplayname',
      'connectorid',
    ]),
  ])

  const refByLogicalName = new Map<string, DataverseConnectionReference>()
  for (const reference of connectionReferences) {
    if (reference.connectionreferencelogicalname) {
      refByLogicalName.set(reference.connectionreferencelogicalname.toLowerCase(), reference)
    }
  }

  const named = bots.filter(
    (bot): bot is DataverseBot & { botid: string } =>
      typeof bot.botid === 'string' && !!bot.botid
  )

  return mapWithConcurrency(named, DETAIL_CONCURRENCY, async (bot) => {
    let components: DataverseBotComponent[] = []
    try {
      components = await dataverseGetAll<DataverseBotComponent>(
        base,
        token,
        'botcomponents',
        ['botcomponentid', 'data', 'content'],
        `_parentbotid_value eq ${bot.botid}`
      )
    } catch {
      // An agent whose components cannot be read is still listed, with no
      // connectors, so it surfaces as "not analyzable" rather than disappearing.
      components = []
    }

    const connectors = new Map<string, ResourceConnector>()
    for (const component of components) {
      for (const { logicalName, apiName } of parseConnectionRefs(
        component.data,
        component.content
      )) {
        const reference = refByLogicalName.get(logicalName.toLowerCase())
        const connectorId = reference?.connectorid ?? apiName
        if (!connectorId) continue
        const key = connectorKey(connectorId)
        if (!key || connectors.has(key)) continue
        connectors.set(key, {
          id: connectorId,
          displayName: reference?.connectionreferencedisplayname ?? undefined,
        })
      }
    }

    return {
      id: bot.botid,
      name: bot.name ?? '(unnamed agent)',
      type: 'Agent' as const,
      environmentId: environment.id,
      environmentName: environment.displayName,
      state: 'Active',
      connectors: [...connectors.values()],
    }
  })
}

export { UpstreamError }

/** Token helpers colocated so the route does not need to know which audience each host wants. */
export async function getResourceTokens(): Promise<{ powerApps: string }> {
  // The Power Apps and Power Automate admin hosts both accept the
  // `service.powerapps.com` audience — this is the same single-audience model the
  // Microsoft.PowerApps.Administration.PowerShell module uses for both endpoints.
  return { powerApps: await getPowerAppsTokenForUser() }
}

export function exemptResourceIdSet(resources: RawExemptResource[]): Set<string> {
  const ids = new Set<string>()
  for (const resource of resources) {
    const raw = resource.id ?? resource.resourceId ?? resource.name
    if (typeof raw !== 'string' || !raw) continue
    ids.add(raw.toLowerCase())
    // Exemptions are sometimes recorded as full resource paths; index the leaf id too.
    const leaf = raw.split('/').filter(Boolean).pop()
    if (leaf) ids.add(leaf.toLowerCase())
  }
  return ids
}
