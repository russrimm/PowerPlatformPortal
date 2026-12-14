import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { getServerTokens } from '@/lib/getServerToken'
import { getBapTokenForUser } from '@/lib/graphClient'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min } from '@/lib/cache'
import { GUID_RE, isSameCollectionUrl } from '@/lib/validators'
import { resolveSameOriginNextLink } from '@/lib/continuationLink'
import { INVENTORY_QUERY_URL, LAST_USED_JOIN_CLAUSE } from '@/lib/power-platform-inventory-api'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { logUpstreamFailure } from '@/lib/upstreamFailure'
import { getInventoryReportPreset } from '@/lib/power-platform/inventoryReportCatalog'
import { hasUnsupportedInventoryFilters, inventoryReportFiltersSchema, isMissingRequiredInventoryAsset } from '@/lib/power-platform/inventoryReportContracts'
import { FLOW_TRIGGER_EXTEND_CLAUSES, FLOW_TRIGGER_PROJECTIONS } from '@/lib/power-platform/inventoryFlowFields'
import { getInventoryPresetPage } from '@/lib/power-platform/inventoryReports.server'
import { getM365AgentFlowsPage, M365FlowReportError } from '@/lib/power-platform/inventoryM365Flows.server'
import { CONSOLIDATED_INVENTORY_REPORTS } from '@/lib/power-platform/inventoryConsolidated'
import { getConsolidatedInventorySnapshot } from '@/lib/power-platform/inventoryConsolidated.server'
import { UnsupportedInventoryTenantError } from '@/lib/power-platform/inventoryAccess.server'
import { formatAgentHarness, resolveAgentHarness } from '@/lib/copilot-studio/agentHarness'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { fetchWithRetry as fetchWithThrottleRetry } from '@/lib/graphFetch'
import {
  describeWorkflowState,
  extractCloudFlowTriggers,
  isDefinitelyNotHttpTrigger,
  isHttpRequestTrigger,
} from '@/lib/power-platform/cloudFlowTriggers'

export const runtime = 'nodejs'

const presetRequestSchema = inventoryReportFiltersSchema.extend({
  tenant: z.uuid().optional(),
  skipToken: z.string().min(1).max(32768).optional(),
})

const POWER_PLATFORM_API_URL = 'https://api.powerplatform.com'
const BAP_API_URL = 'https://api.bap.microsoft.com'
const BAP_API_VERSION = '2021-04-01'
const BAP_LIST_TIMEOUT_MS = 30_000
const SYSTEM_OWNER_GUIDS = new Set([
  '00000000-0000-0000-0000-000000000000',
  '00000000-0000-0000-0000-5157eaa02fcd',
])
const CONNECTOR_USAGE_RESOURCE_TYPES = [
  'microsoft.powerapps/canvasapps',
  'microsoft.powerapps/modeldrivenapps',
  // Live inventory returns powerPlatformConnectors for code apps and for managed/App Builder apps, so
  // their connector usage is counted too. Learn's schema page still lists them as not emitting it.
  'microsoft.powerapps/codeapps',
  'microsoft.powerapps/apps',
  'microsoft.powerautomate/cloudflows',
  'microsoft.powerautomate/agentflows',
  'microsoft.powerautomate/m365agentflows',
  'microsoft.copilotstudio/agents',
]
const CONNECTOR_USAGE_PAGE_SIZE = 5000
const CONNECTOR_USAGE_MAX_PAGES = 5

const ENVIRONMENT_RESOURCE_TYPE = 'microsoft.powerplatform/environments'
const CONNECTOR_CATALOG_RESOURCE_TYPE = 'microsoft.powerplatformconnector/connectors'

// Resource types that carry properties.isQuarantined.
// Source: https://learn.microsoft.com/en-us/power-platform/admin/inventory-schema
const QUARANTINE_CAPABLE_TYPES = [
  'microsoft.powerapps/canvasapps',
  'microsoft.powerapps/modeldrivenapps',
  'microsoft.powerapps/codeapps',
  'microsoft.powerapps/apps',
]

// Flow resource types that emit properties.trigger / properties.triggerOperation.
const FLOW_RESOURCE_TYPES = [
  'microsoft.powerautomate/cloudflows',
  'microsoft.powerautomate/agentflows',
  'microsoft.powerautomate/m365agentflows',
]

type InventoryRow = Record<string, unknown>

interface TimeoutLikeError {
  name?: string
  code?: string
  cause?: {
    code?: string
  }
}

interface InventoryListResponse {
  value?: InventoryRow[]
  data?: InventoryRow[]
  skipToken?: string | null
  SkipToken?: string | null
  nextLink?: string | null
  [key: string]: unknown
}

interface UserTokens {
  accessToken?: string | null
  idToken?: string | null
  refreshToken?: string | null
}

interface DesktopFlowsReportOptions {
  userTokens: UserTokens
  maxEnvironments?: number
  maxTotalRows?: number
  perEnvironmentTop?: number
}

interface ConnectorUsage {
  connectorId: string
  resources: Set<string>
  resourceTypes: Map<string, number>
}

interface EnvironmentConnectorUsage extends ConnectorUsage {
  environmentId: string
}

interface InventoryQuery {
  TableName: string
  Options?: {
    Top?: number
    Skip?: number
    SkipToken?: string
    [key: string]: unknown
  }
  Clauses: Array<Record<string, unknown>>
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function isTimeoutLikeError(error: unknown): error is TimeoutLikeError {
  if (!error) return false
  const candidate = error as TimeoutLikeError
  if (candidate.name === 'AbortError') return true
  const code = candidate.cause?.code || candidate.code
  return code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT'
}

function formatFriendlyDateTime(value: unknown) {
  if (!value) return '-'
  if (!(typeof value === 'string' || typeof value === 'number' || value instanceof Date)) return String(value)

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)

  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}

// The Resource Query proxy sometimes serializes dynamic scalars as strings, and
// KQL scalar functions can return 0/1 instead of booleans — accept all shapes.
function toOptionalBool(value: unknown) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1') return true
    if (normalized === 'false' || normalized === '0') return false
  }
  return null
}

// properties.isCLIAgent marks the agent generation: true = Modern agent,
// false or absent = Classic agent.
function formatAgentType(value: unknown) {
  return toOptionalBool(value) === true ? 'Modern' : 'Classic'
}


function toCountValue(value: unknown) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

// Azure Resource Graph returns dynamic columns as real arrays, but the Power
// Platform proxy sometimes serializes them as JSON strings — accept both.
function toChannelList(value: unknown) {
  if (Array.isArray(value)) return value.join(', ')
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) return parsed.join(', ')
      } catch {
        // fall through to the raw string
      }
    }
    return trimmed || null
  }
  return null
}

// Flatten the nested/dynamic Copilot Studio agent inventory fields into scalar
// columns so the report grid stays readable, and normalize the isCLIAgent flag
// into a friendly agent type label. The key order below is the column order
// rendered by the inventory reports grid.
function mapCopilotAgentRow(row: InventoryRow) {
  const viewers = parseProperties(row.sharedWithViewers)
  const editors = parseProperties(row.sharedWithEditors)

  return {
    agentName: row.agentName ?? null,
    agentType: formatAgentType(row.isCLIAgent),
    harness: formatAgentHarness(resolveAgentHarness(row)),
    agentId: row.agentId ?? null,
    schemaName: row.schemaName ?? null,
    createdIn: row.createdIn ?? null,
    environmentName: row.environmentName ?? null,
    environmentId: row.environmentId ?? null,
    environmentType: row.environmentType ?? null,
    environmentRegion: row.environmentRegion ?? row.location ?? null,
    environmentIsManaged: row.environmentIsManaged ?? null,
    environmentGroupName: row.environmentGroupName ?? null,
    environmentGroupId: row.environmentGroupId ?? null,
    createdOn: row.createdOn ?? null,
    createdByName: null,
    createdByGuid: row.createdByGuid ?? null,
    ownerName: null,
    ownerGuid: row.ownerGuid ?? null,
    publishedOn: row.publishedOn ?? null,
    lastUsed: row.lastUsed ?? null,
    orchestration: row.orchestration ?? null,
    model: row.model ?? null,
    authentication: row.authentication ?? null,
    channels: toChannelList(row.channels),
    sharedWithViewersUserCount: toCountValue(viewers.userCount),
    sharedWithViewersGroupCount: toCountValue(viewers.groupCount),
    sharedWithViewersEntireTenant: viewers.entireTenant ?? null,
    sharedWithEditorsUserCount: toCountValue(editors.userCount),
    sharedWithEditorsGroupCount: toCountValue(editors.groupCount),
    isWebSearchEnabledForKnowledge: row.isWebSearchEnabledForKnowledge ?? null,
    distinctConnectors: row.distinctConnectors ?? null,
    distinctConnectorOps: row.distinctConnectorOps ?? null,
    isManaged: row.isManaged ?? null,
    isQuarantined: row.isQuarantined ?? null,
    quarantinedAt: row.quarantinedAt ?? null,
    entraAgentId: row.entraAgentId ?? null,
    entraAgentBlueprintId: row.entraAgentBlueprintId ?? null,
    entraAppId: row.entraAppId ?? null,
  }
}

async function fetchWithRetry(url: string, options: RequestInit, { timeoutMs = 20000, maxRetries = 2 } = {}): Promise<Response> {
  let lastError: unknown = null

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      })
      clearTimeout(timeout)
      return response
    } catch (error) {
      clearTimeout(timeout)
      lastError = error
      if (attempt >= maxRetries) break
      await sleep((attempt + 1) * 800)
    }
  }

  throw lastError
}

function normalizeDataverseWebApiBase(instanceUrl: string | null | undefined) {
  if (!instanceUrl) return null
  let cleanedUrl = String(instanceUrl).replace(/\/+$/, '')
  if (!/^https:\/\//i.test(cleanedUrl)) return null
  if (!cleanedUrl.includes('.api.') && cleanedUrl.includes('.crm.dynamics.com')) {
    cleanedUrl = cleanedUrl.replace('.crm.dynamics.com', '.api.crm.dynamics.com')
  }
  return `${cleanedUrl}/api/data/v9.2`
}

async function listEnvironmentsWithInstanceUrls(bapToken: string, maxEnvironments: number) {
  const envs: InventoryRow[] = []
  let url: string | null = `${BAP_API_URL}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${BAP_API_VERSION}&$expand=properties.linkedEnvironmentMetadata`
  let truncated = false
  while (url && envs.length < maxEnvironments) {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${bapToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(BAP_LIST_TIMEOUT_MS),
    })
    if (!res.ok) {
      logUpstreamFailure('Inventory Report BAP environments', res, await res.text().catch(() => ''))
      throw new Error(`BAP environment list failed (${res.status})`)
    }
    const data = await res.json() as InventoryListResponse
    const value = Array.isArray(data?.value) ? data.value : []
    for (const env of value) {
      envs.push(env)
      if (envs.length >= maxEnvironments) break
    }
    // The bearer token is forwarded, so the continuation must stay on the BAP origin.
    const nextLink: string | null = data?.nextLink || null
    url = nextLink ? resolveSameOriginNextLink(nextLink, url, { allowedOrigin: BAP_API_URL }) : null
    if (nextLink && !url) throw new Error('BAP returned a continuation link outside its API origin')
  }
  if (url) truncated = true
  return { envs, truncated }
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let index = 0
  const workers = new Array(Math.min(concurrency, items.length)).fill(null).map(async () => {
    while (true) {
      const current = index
      index += 1
      if (current >= items.length) return
      results[current] = await mapper(items[current], current)
    }
  })
  await Promise.all(workers)
  return results
}

async function buildDesktopFlowsReport({ userTokens, maxEnvironments = 25, maxTotalRows = 500, perEnvironmentTop = 50 }: DesktopFlowsReportOptions) {
  const bapToken = await getBapTokenForUser()
  const { envs, truncated: environmentsTruncated } = await listEnvironmentsWithInstanceUrls(bapToken, maxEnvironments)

  const environments = envs
    .map((env) => {
      const properties = parseProperties(env.properties)
      const linkedEnvironmentMetadata = parseProperties(properties.linkedEnvironmentMetadata)
      const instanceUrl = typeof linkedEnvironmentMetadata.instanceUrl === 'string' ? linkedEnvironmentMetadata.instanceUrl : null
      const webApiBase = normalizeDataverseWebApiBase(instanceUrl)
      return {
        environmentId: typeof env.name === 'string' ? env.name : undefined,
        environmentName: properties.displayName || properties.environmentSku || env.name,
        location: env.location,
        instanceUrl,
        webApiBase,
      }
    })
    .filter((e) => !!e.webApiBase)

  let anyEnvironmentFailed = false
  const rows: InventoryRow[] = []

  await mapWithConcurrency(environments, 4, async (env) => {
    if (rows.length >= maxTotalRows) return
    try {
      const token = await getDataverseDelegatedToken({
        userAccessToken: userTokens.accessToken,
        userIdToken: userTokens.idToken,
        refreshToken: userTokens.refreshToken,
        instanceUrl: env.instanceUrl,
      })

      const url = `${env.webApiBase}/workflows?$select=name,workflowid,createdon,modifiedon&$filter=category%20eq%206&$orderby=name&$top=${perEnvironmentTop}`
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
        },
      })

      if (!res.ok) {
        anyEnvironmentFailed = true
        return
      }

      const data = await res.json() as InventoryListResponse
      const value = Array.isArray(data?.value) ? data.value : []
      for (const item of value) {
        if (rows.length >= maxTotalRows) break
        rows.push({
          environmentId: env.environmentId,
          environmentName: env.environmentName,
          location: env.location,
          flowName: item?.name || '-',
          workflowId: item?.workflowid || '-',
          createdOn: item?.createdon || null,
          modifiedOn: item?.modifiedon || null,
        })
      }
    } catch {
      anyEnvironmentFailed = true
    }
  })

  return {
    count: rows.length,
    data: rows,
    totalRecords: rows.length,
    resultTruncated: environmentsTruncated || anyEnvironmentFailed || rows.length >= maxTotalRows,
    skipToken: null,
    pageSize: maxTotalRows,
    hasMore: false,
  }
}

function parseProperties(value: unknown): InventoryRow {
  if (!value) return {}
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown
      return typeof parsed === 'object' && parsed !== null ? parsed as InventoryRow : {}
    } catch {
      return {}
    }
  }
  return typeof value === 'object' ? value as InventoryRow : {}
}

function asArray(value: unknown): InventoryRow[] {
  return Array.isArray(value) ? value.filter((item): item is InventoryRow => typeof item === 'object' && item !== null) : []
}

function getConnectorId(connector: unknown) {
  if (!connector || typeof connector !== 'object') return null
  const connectorRecord = connector as InventoryRow
  const raw =
    connectorRecord.connectorId ??
    connectorRecord.connectorid ??
    connectorRecord.ConnectorId ??
    connectorRecord.id ??
    connectorRecord.name ??
    connectorRecord.connectionName
  const connectorId = typeof raw === 'string' ? raw.trim() : ''
  return connectorId || null
}

function getEnvironmentId(row: InventoryRow, properties: InventoryRow) {
  const raw = row.environmentId ?? row.envId ?? properties.environmentId
  const environmentId = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim()
  return environmentId || 'Unknown'
}

function getResourceKey(row: InventoryRow) {
  const raw = row.name ?? row.id ?? row.displayName
  const resourceKey = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim()
  return resourceKey || crypto.randomUUID()
}

// Canvas apps store their connector array under properties.connectors, while
// flows/agents/model-driven apps store theirs under properties.powerPlatformConnectors.
// Prefer whichever field actually has entries so callers get accurate counts
// regardless of resource type.
function getConnectorsArrayForRow(row: InventoryRow, properties: InventoryRow) {
  const powerPlatformConnectors = asArray(row.powerPlatformConnectors ?? properties.powerPlatformConnectors)
  if (powerPlatformConnectors.length > 0) return powerPlatformConnectors
  return asArray(row.connectors ?? properties.connectors)
}

// Normalizes a raw connector ID/slug (e.g. "shared_sharepointonline") into an
// admin-friendly display name (e.g. "Sharepoint Online"). Kept in sync with
// connectorDisplayNameFromSlug() in ../environments/utils/connectorBadges.tsx —
// that file is 'use client' and isn't safe to import from a server route.
function getConnectorDisplayName(connectorId: string): string {
  const lastSegment = connectorId.split('?')[0]?.split('/').filter(Boolean).pop() ?? connectorId
  const slug = lastSegment.toLowerCase()
  if (!slug) return 'Connector'
  return slug
    .replace(/^shared_/, '')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

// Per-connector app usage for canvas apps: which connectors are in use, how
// many canvas apps use each one, and which apps those are — so admins can see
// exactly where a connector is used instead of just an aggregate count.
function buildConnectorAppUsageAggregation(resourceRows: InventoryRow[]) {
  const connectorApps = new Map<string, Array<{ appName: string; appId: string; environmentId: string }>>()

  for (const row of resourceRows) {
    const type = String(row.type ?? '').toLowerCase()
    if (type !== 'microsoft.powerapps/canvasapps') continue

    const properties = parseProperties(row.properties)
    const connectors = getConnectorsArrayForRow(row, properties)
    const connectorIds = [...new Set(connectors.map(getConnectorId).filter((id): id is string => Boolean(id)))]
    const app = {
      appName: String(row.displayName ?? properties.displayName ?? row.name ?? 'Untitled app'),
      appId: getResourceKey(row),
      environmentId: getEnvironmentId(row, properties),
    }

    for (const connectorId of connectorIds) {
      if (!connectorApps.has(connectorId)) {
        connectorApps.set(connectorId, [])
      }
      connectorApps.get(connectorId)?.push(app)
    }
  }

  return [...connectorApps.entries()]
    .map(([connectorId, apps]) => ({
      connectorName: getConnectorDisplayName(connectorId),
      AppCount: apps.length,
      apps: apps.sort((left, right) => left.appName.localeCompare(right.appName)),
    }))
    .sort((left, right) => right.AppCount - left.AppCount || left.connectorName.localeCompare(right.connectorName))
}

function buildConnectorUsageAggregation(resourceRows: InventoryRow[]) {
  const connectorUsage = new Map<string, EnvironmentConnectorUsage>()
  const canvasAppCounts = new Map<string, Set<string>>()

  for (const row of resourceRows) {
    const properties = parseProperties(row.properties)
    const type = String(row.type ?? '').toLowerCase()
    const environmentId = getEnvironmentId(row, properties)
    const resourceKey = getResourceKey(row)
    const powerPlatformConnectors = getConnectorsArrayForRow(row, properties)
    const legacyConnectors = asArray(row.connectors ?? properties.connectors)

    if (type === 'microsoft.powerapps/canvasapps' && legacyConnectors.length > 0) {
      let appSet = canvasAppCounts.get(environmentId)
      if (!appSet) {
        appSet = new Set()
        canvasAppCounts.set(environmentId, appSet)
      }
      appSet.add(resourceKey)
    }

    const connectorIdsForResource = new Set<string>()
    for (const connector of powerPlatformConnectors) {
      const connectorId = getConnectorId(connector)
      if (connectorId) connectorIdsForResource.add(connectorId)
    }

    for (const connectorId of connectorIdsForResource) {
      const key = `${environmentId}\u0000${connectorId}`
      if (!connectorUsage.has(key)) {
        connectorUsage.set(key, {
          environmentId,
          connectorId,
          resources: new Set(),
          resourceTypes: new Map(),
        })
      }

      const usage = connectorUsage.get(key)
      if (!usage) continue
      usage.resources.add(resourceKey)
      usage.resourceTypes.set(type, (usage.resourceTypes.get(type) ?? 0) + 1)
    }
  }

  const rows = [...connectorUsage.values()].map((usage) => ({
    environmentId: usage.environmentId,
    connectorId: usage.connectorId,
    ResourceCount: usage.resources.size,
    AppCount: canvasAppCounts.get(usage.environmentId)?.size ?? 0,
    resourceTypes: [...usage.resourceTypes.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([resourceType, count]) => `${resourceType} (${count})`)
      .join(', '),
  }))

  for (const [environmentId, apps] of canvasAppCounts.entries()) {
    if (rows.some((row) => row.environmentId === environmentId)) continue
    rows.push({
      environmentId,
      connectorId: '(no powerPlatformConnectors returned)',
      ResourceCount: 0,
      AppCount: apps.size,
      resourceTypes: 'microsoft.powerapps/canvasapps',
    })
  }

  rows.sort((left, right) => {
    const environmentCompare = String(left.environmentId).localeCompare(String(right.environmentId))
    if (environmentCompare !== 0) return environmentCompare
    return Number(right.ResourceCount) - Number(left.ResourceCount)
  })

  return rows
}

function buildTopConnectorsUsedAggregation(resourceRows: InventoryRow[]) {
  const connectorUsage = new Map<string, ConnectorUsage>()

  for (const row of resourceRows) {
    const properties = parseProperties(row.properties)
    const type = String(row.type ?? '').toLowerCase()
    const resourceKey = getResourceKey(row)
    const powerPlatformConnectors = getConnectorsArrayForRow(row, properties)
    const connectorIdsForResource = new Set<string>()

    for (const connector of powerPlatformConnectors) {
      const connectorId = getConnectorId(connector)
      if (connectorId) connectorIdsForResource.add(connectorId)
    }

    for (const connectorId of connectorIdsForResource) {
      if (!connectorUsage.has(connectorId)) {
        connectorUsage.set(connectorId, {
          connectorId,
          resources: new Set(),
          resourceTypes: new Map(),
        })
      }

      const usage = connectorUsage.get(connectorId)
      if (!usage) continue
      usage.resources.add(resourceKey)
      usage.resourceTypes.set(type, (usage.resourceTypes.get(type) ?? 0) + 1)
    }
  }

  return [...connectorUsage.values()]
    .map((usage) => ({
      connectorId: usage.connectorId,
      ResourceCount: usage.resources.size,
      resourceTypes: [...usage.resourceTypes.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([resourceType, count]) => `${resourceType} (${count})`)
        .join(', '),
    }))
    .sort((left, right) => Number(right.ResourceCount) - Number(left.ResourceCount))
    .slice(0, 10)
}

function buildConnectorOptionsAggregation(resourceRows: InventoryRow[]) {
  const connectorUsage = new Map<string, { connectorId: string; resources: Set<string> }>()

  for (const row of resourceRows) {
    const properties = parseProperties(row.properties)
    const resourceKey = getResourceKey(row)
    const powerPlatformConnectors = getConnectorsArrayForRow(row, properties)
    const connectorIdsForResource = new Set<string>()

    for (const connector of powerPlatformConnectors) {
      const connectorId = getConnectorId(connector)
      if (connectorId) connectorIdsForResource.add(connectorId)
    }

    for (const connectorId of connectorIdsForResource) {
      if (!connectorUsage.has(connectorId)) {
        connectorUsage.set(connectorId, {
          connectorId,
          resources: new Set(),
        })
      }

      const usage = connectorUsage.get(connectorId)
      if (!usage) continue
      usage.resources.add(resourceKey)
    }
  }

  return [...connectorUsage.values()]
    .map((usage) => ({
      connectorId: usage.connectorId,
      ResourceCount: usage.resources.size,
    }))
    .sort((left, right) => {
      const countCompare = Number(right.ResourceCount) - Number(left.ResourceCount)
      if (countCompare !== 0) return countCompare
      return String(left.connectorId).localeCompare(String(right.connectorId))
    })
}

function buildResourcesUsingConnectorAggregation(resourceRows: InventoryRow[], selectedConnectorId: string) {
  const rows: InventoryRow[] = []
  const seen = new Set<string>()

  for (const row of resourceRows) {
    const properties = parseProperties(row.properties)
    const powerPlatformConnectors = getConnectorsArrayForRow(row, properties)

    for (const connector of powerPlatformConnectors) {
      const connectorId = getConnectorId(connector)
      if (connectorId !== selectedConnectorId) continue

      const resourceId = getResourceKey(row)
      const key = `${resourceId}\u0000${connectorId}`
      if (seen.has(key)) continue
      seen.add(key)

      rows.push({
        resourceName: String(row.displayName ?? properties.displayName ?? row.name ?? '-'),
        resourceId,
        resourceType: String(row.type ?? '-'),
        environmentId: getEnvironmentId(row, properties),
        operationsUsed: connector.operations ?? '-',
      })
    }
  }

  rows.sort((left, right) => {
    const environmentCompare = String(left.environmentId).localeCompare(String(right.environmentId))
    if (environmentCompare !== 0) return environmentCompare
    const typeCompare = String(left.resourceType).localeCompare(String(right.resourceType))
    if (typeCompare !== 0) return typeCompare
    return String(left.resourceName).localeCompare(String(right.resourceName))
  })

  return rows
}

async function fetchConnectorUsageResourceRows(ppToken: string) {
  const allRows: InventoryRow[] = []
  let skipToken: string | null = null
  let pageCount = 0
  let truncated = false

  do {
    const query = {
      TableName: 'PowerPlatformResources',
      Options: {
        Top: CONNECTOR_USAGE_PAGE_SIZE,
        ...(skipToken ? { SkipToken: skipToken } : {}),
      },
      Clauses: [
        {
          $type: 'where',
          FieldName: 'type',
          Operator: 'in~',
          Values: CONNECTOR_USAGE_RESOURCE_TYPES.map((type) => `'${type}'`),
        },
        {
          $type: 'project',
          FieldList: [
            'name',
            'type',
            'displayName = properties.displayName',
            'environmentId = properties.environmentId',
            'powerPlatformConnectors = properties.powerPlatformConnectors',
            'connectors = properties.connectors',
          ],
        },
      ],
    }

    const response = await fetchWithRetry(
      INVENTORY_QUERY_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ppToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(query),
      },
      { timeoutMs: 20000, maxRetries: 2 }
    )

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Failed to fetch connector usage data: ${response.status} ${errorText}`)
    }

    const page = await response.json() as InventoryListResponse
    const pageRows = Array.isArray(page?.data) ? page.data : Array.isArray(page?.value) ? page.value : []
    allRows.push(...pageRows)
    skipToken = page?.skipToken || null
    pageCount += 1
    truncated = !!skipToken && pageCount >= CONNECTOR_USAGE_MAX_PAGES
  } while (skipToken && pageCount < CONNECTOR_USAGE_MAX_PAGES)

  return { allRows, truncated }
}

// Canvas-apps-only fetch with the extra fields (ownerGuid, createdAt) needed by
// the canvas-app connector reports. array_length()/where over properties.connectors
// is not reliable through the Resource Query clause engine (see note on
// buildConnectorAppUsageAggregation), so these reports project the
// raw fields and compute counts/filters in JS instead.
async function fetchCanvasAppConnectorRows(ppToken: string) {
  const allRows: InventoryRow[] = []
  let skipToken: string | null = null
  let pageCount = 0
  let truncated = false

  do {
    const query = {
      TableName: 'PowerPlatformResources',
      Options: {
        Top: CONNECTOR_USAGE_PAGE_SIZE,
        ...(skipToken ? { SkipToken: skipToken } : {}),
      },
      Clauses: [
        {
          $type: 'where',
          FieldName: 'type',
          Operator: '==',
          Values: ["'microsoft.powerapps/canvasapps'"],
        },
        {
          $type: 'extend',
          FieldName: 'ownerGuid',
          Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))',
        },
        {
          $type: 'project',
          FieldList: [
            'name',
            'type',
            'displayName = properties.displayName',
            'environmentId = properties.environmentId',
            'powerPlatformConnectors = properties.powerPlatformConnectors',
            'connectors = properties.connectors',
            'ownerGuid',
            'createdAt = properties.createdAt',
          ],
        },
      ],
    }

    const response = await fetchWithRetry(
      INVENTORY_QUERY_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ppToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(query),
      },
      { timeoutMs: 20000, maxRetries: 2 }
    )

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Failed to fetch canvas app connector data: ${response.status} ${errorText}`)
    }

    const page = await response.json() as InventoryListResponse
    const pageRows = Array.isArray(page?.data) ? page.data : Array.isArray(page?.value) ? page.value : []
    allRows.push(...pageRows)
    skipToken = page?.skipToken || null
    pageCount += 1
    truncated = !!skipToken && pageCount >= CONNECTOR_USAGE_MAX_PAGES
  } while (skipToken && pageCount < CONNECTOR_USAGE_MAX_PAGES)

  return { allRows, truncated }
}

// "Has connectors" vs "No connectors" segmentation of the canvas app estate.
function buildConnectorCoverageAggregation(resourceRows: InventoryRow[]) {
  let withConnectors = 0
  let withoutConnectors = 0

  for (const row of resourceRows) {
    const properties = parseProperties(row.properties)
    const connectors = getConnectorsArrayForRow(row, properties)
    if (connectors.length > 0) withConnectors += 1
    else withoutConnectors += 1
  }

  const rows: InventoryRow[] = []
  if (withConnectors > 0) rows.push({ hasConnectors: 'Has connectors', AppCount: withConnectors })
  if (withoutConnectors > 0) rows.push({ hasConnectors: 'No connectors', AppCount: withoutConnectors })
  return rows
}

// Doc parity: "Distribution of connector count per resource" — how many
// resources use 0, 1, 2, or more connectors, across every resource type that
// emits properties.powerPlatformConnectors. Bins are produced in JS because the
// Resource Query clause engine has no reliable array_length() over the dynamic
// connectors field.
function buildConnectorCountPerResourceAggregation(resourceRows: InventoryRow[]) {
  const bins = new Map<number, number>()

  for (const row of resourceRows) {
    const properties = parseProperties(row.properties)
    const connectors = getConnectorsArrayForRow(row, properties)
    const connectorIds = new Set(connectors.map(getConnectorId).filter((id): id is string => Boolean(id)))
    const connectorCount = connectorIds.size > 0 ? connectorIds.size : connectors.length

    bins.set(connectorCount, (bins.get(connectorCount) ?? 0) + 1)
  }

  const total = resourceRows.length

  return [...bins.entries()]
    .sort(([left], [right]) => left - right)
    .map(([connectorCount, resourceCount]) => ({
      connectorCount,
      resourceCount,
      sharePercent: total > 0 ? Math.round((resourceCount / total) * 100) : 0,
    }))
}

// Canvas apps ranked by connector count, highest complexity first.
function buildTopConnectorsAggregation(resourceRows: InventoryRow[]) {
  const rows = resourceRows.map((row: InventoryRow) => {
    const properties = parseProperties(row.properties)
    const connectors = getConnectorsArrayForRow(row, properties)
    const connectorIds = [...new Set(connectors.map(getConnectorId).filter((id): id is string => Boolean(id)))]
    const connectorCount = connectorIds.length > 0 ? connectorIds.length : connectors.length

    return {
      appName: String(row.displayName ?? properties.displayName ?? row.name ?? '-'),
      appId: getResourceKey(row),
      environmentId: getEnvironmentId(row, properties),
      connectorCount,
      connectors: connectorIds,
      ownerGuid: row.ownerGuid ?? properties.ownerGuid ?? null,
    }
  })

  return rows.sort((left, right) => {
    const countCompare = Number(right.connectorCount) - Number(left.connectorCount)
    if (countCompare !== 0) return countCompare
    return String(left.appName).localeCompare(String(right.appName))
  })
}

// Canvas apps that have at least one connector, with their full connector arrays.
function buildCanvasAppsWithConnectorsAggregation(resourceRows: InventoryRow[]) {
  const rows: InventoryRow[] = []

  for (const row of resourceRows) {
    const properties = parseProperties(row.properties)
    const connectors = getConnectorsArrayForRow(row, properties)
    const connectorIds = [...new Set(connectors.map(getConnectorId).filter((id): id is string => Boolean(id)))]
    const connectorCount = connectorIds.length > 0 ? connectorIds.length : connectors.length
    if (connectorCount === 0) continue

    rows.push({
      appName: String(row.displayName ?? properties.displayName ?? row.name ?? '-'),
      appId: getResourceKey(row),
      environmentId: getEnvironmentId(row, properties),
      connectors: connectorIds,
      connectorCount,
      ownerGuid: row.ownerGuid ?? properties.ownerGuid ?? null,
      createdAt: row.createdAt ?? properties.createdAt ?? null,
    })
  }

  return rows.sort((left, right) => String(left.appName).localeCompare(String(right.appName)))
}

// Canvas apps with connection-type data projected (invoker vs shared credentials).
function buildConnectionTypeBreakdownAggregation(resourceRows: InventoryRow[]) {
  const rows = resourceRows.map((row: InventoryRow) => {
    const properties = parseProperties(row.properties)
    const connectors = getConnectorsArrayForRow(row, properties)
    const connectorIds = [...new Set(connectors.map(getConnectorId).filter((id): id is string => Boolean(id)))]
    const connectorCount = connectorIds.length > 0 ? connectorIds.length : connectors.length

    return {
      appName: String(row.displayName ?? properties.displayName ?? row.name ?? '-'),
      appId: getResourceKey(row),
      environmentId: getEnvironmentId(row, properties),
      connectors,
      connectorCount,
    }
  })

  return rows.sort((left, right) => String(left.appName).localeCompare(String(right.appName)))
}

/** True if any connector entry on the app uses a shared (single-credential-for-all-users) connection. */
function connectorUsesSharedConnection(connector: InventoryRow) {
  if (!connector || typeof connector !== 'object') return false
  const candidates = [connector.connectionType, connector.type, connector.tier, connector.apiTier]
  if (candidates.some((value) => typeof value === 'string' && value.toLowerCase() === 'shared')) return true
  // Fall back to a loose substring match in case the "shared" marker lives in a
  // field shape we haven't accounted for above.
  try {
    return JSON.stringify(connector).toLowerCase().includes('"shared"')
  } catch {
    return false
  }
}

// Canvas apps that use at least one shared connection — security audit view.
function buildSharedConnectionAppsAggregation(resourceRows: InventoryRow[]) {
  const rows: InventoryRow[] = []

  for (const row of resourceRows) {
    const properties = parseProperties(row.properties)
    const connectors = getConnectorsArrayForRow(row, properties)
    if (!connectors.some(connectorUsesSharedConnection)) continue

    const connectorIds = [...new Set(connectors.map(getConnectorId).filter((id): id is string => Boolean(id)))]
    const connectorCount = connectorIds.length > 0 ? connectorIds.length : connectors.length

    rows.push({
      appName: String(row.displayName ?? properties.displayName ?? row.name ?? '-'),
      appId: getResourceKey(row),
      environmentId: getEnvironmentId(row, properties),
      connectors: connectorIds,
      connectorCount,
      ownerGuid: row.ownerGuid ?? properties.ownerGuid ?? null,
    })
  }

  return rows.sort((left, right) => String(left.appName).localeCompare(String(right.appName)))
}

async function buildConnectorCoverageReport(ppToken: string) {
  const { allRows, truncated } = await fetchCanvasAppConnectorRows(ppToken)
  const data = buildConnectorCoverageAggregation(allRows)

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Connector coverage was calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} canvas apps. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

async function buildTopConnectorsReport(ppToken: string, accessToken?: string | null) {
  const { allRows, truncated } = await fetchCanvasAppConnectorRows(ppToken)
  let data = buildTopConnectorsAggregation(allRows)

  try {
    if (accessToken) data = await enrichOwnerData(data, accessToken)
  } catch (enrichError) {
    console.error('[Inventory Report] Failed to enrich owner data:', enrichError)
  }

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Top connectors were calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} canvas apps. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

async function buildCanvasAppsWithConnectorsReport(ppToken: string, accessToken?: string | null) {
  const { allRows, truncated } = await fetchCanvasAppConnectorRows(ppToken)
  let data = buildCanvasAppsWithConnectorsAggregation(allRows)

  try {
    if (accessToken) data = await enrichOwnerData(data, accessToken)
  } catch (enrichError) {
    console.error('[Inventory Report] Failed to enrich owner data:', enrichError)
  }

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Canvas apps with connectors were calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} canvas apps. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

async function buildConnectionTypeBreakdownReport(ppToken: string) {
  const { allRows, truncated } = await fetchCanvasAppConnectorRows(ppToken)
  const data = buildConnectionTypeBreakdownAggregation(allRows)

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Connection type breakdown was calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} canvas apps. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

async function buildSharedConnectionAppsReport(ppToken: string, accessToken?: string | null) {
  const { allRows, truncated } = await fetchCanvasAppConnectorRows(ppToken)
  let data = buildSharedConnectionAppsAggregation(allRows)

  try {
    if (accessToken) data = await enrichOwnerData(data, accessToken)
  } catch (enrichError) {
    console.error('[Inventory Report] Failed to enrich owner data:', enrichError)
  }

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Shared-connection apps were calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} canvas apps. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

async function buildConnectorUsageByEnvironmentReport(ppToken: string) {
  const { allRows, truncated } = await fetchConnectorUsageResourceRows(ppToken)

  const data = buildConnectorUsageAggregation(allRows)

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Connector usage was aggregated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} resources. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

async function buildTopConnectorsUsedReport(ppToken: string) {
  const { allRows, truncated } = await fetchConnectorUsageResourceRows(ppToken)
  const data = buildTopConnectorsUsedAggregation(allRows)

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Top connectors used was calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} resources. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

// Canvas-apps-only connector usage report: one row per connector, with the
// number of canvas apps using it and the individual app names, so admins can
// see exactly which apps depend on each connector instead of just a count.
async function buildConnectorCountDistributionReport(ppToken: string) {
  const { allRows, truncated } = await fetchConnectorUsageResourceRows(ppToken)
  const data = buildConnectorAppUsageAggregation(allRows)

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Connector count distribution was calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} resources. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

/**
 * Doc parity: "Distribution of connector count per resource" — bins every
 * connector-carrying resource type by how many distinct connectors it uses.
 */
async function buildConnectorCountPerResourceReport(ppToken: string) {
  const { allRows, truncated } = await fetchConnectorUsageResourceRows(ppToken)
  const data = buildConnectorCountPerResourceAggregation(allRows)

  return aggregatedReportResult(
    data,
    truncated,
    `Connector count distribution was calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} resources. Narrow the tenant inventory or rerun later for complete results.`
  )
}

async function buildConnectorOptionsReport(ppToken: string) {
  const { allRows, truncated } = await fetchConnectorUsageResourceRows(ppToken)
  const data = buildConnectorOptionsAggregation(allRows)

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Connector list was calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} resources. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

// Fetch all microsoft.copilotstudio/agents rows with the powerPlatformConnectors array intact,
// so we can flatten per-operation fields server-side. Resource Query clause format does not
// support mv-expand, so this fetcher pages through agents and a separate aggregator flattens them.
async function fetchCopilotAgentRows(ppToken: string) {
  const allRows: InventoryRow[] = []
  let skipToken: string | null = null
  let pageCount = 0
  let truncated = false

  do {
    const query = {
      TableName: 'PowerPlatformResources',
      Options: {
        Top: CONNECTOR_USAGE_PAGE_SIZE,
        ...(skipToken ? { SkipToken: skipToken } : {}),
      },
      Clauses: [
        {
          $type: 'where',
          FieldName: 'type',
          Operator: '==',
          Values: ["'microsoft.copilotstudio/agents'"],
        },
        {
          $type: 'project',
          FieldList: [
            'name',
            'type',
            'displayName = properties.displayName',
            'environmentId = properties.environmentId',
            'powerPlatformConnectors = properties.powerPlatformConnectors',
            'capabilitiesCounts = properties.capabilitiesCounts',
          ],
        },
      ],
    }

    const response = await fetchWithRetry(
      INVENTORY_QUERY_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ppToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(query),
      },
      { timeoutMs: 20000, maxRetries: 2 }
    )

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Failed to fetch Copilot agent rows: ${response.status} ${errorText}`)
    }

    const page = await response.json() as InventoryListResponse
    const pageRows = Array.isArray(page?.data) ? page.data : Array.isArray(page?.value) ? page.value : []
    allRows.push(...pageRows)
    skipToken = page?.skipToken || null
    pageCount += 1
    truncated = !!skipToken && pageCount >= CONNECTOR_USAGE_MAX_PAGES
  } while (skipToken && pageCount < CONNECTOR_USAGE_MAX_PAGES)

  return { allRows, truncated }
}

// Flatten each agent's powerPlatformConnectors[].operations[] into one row per operation,
// projecting the per-operation fields documented for microsoft.copilotstudio/agents:
// isEnabled, usedAs, requiresEndUserConsent, whenCanBeUsed, connectionProvider,
// connectionIdSharedByMaker, and createdBy. The inventory lists at most 200 resources
// of each type per agent, so `listTruncated` compares the listed connectors and
// operations with capabilitiesCounts.
// https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-agent-inventory#known-limitations
function buildAgentConnectorOperationsAggregation(agentRows: InventoryRow[]) {
  const rows: InventoryRow[] = []

  for (const row of agentRows) {
    const properties = parseProperties(row.properties)
    const agentId = getResourceKey(row)
    const agentName = String(row.displayName ?? properties.displayName ?? agentId)
    const environmentId = getEnvironmentId(row, properties)
    const connectors = asArray(row.powerPlatformConnectors ?? properties.powerPlatformConnectors)
    const capabilitiesCounts = parseProperties(row.capabilitiesCounts ?? properties.capabilitiesCounts)
    const distinctConnectors = toCountValue(capabilitiesCounts?.distinctPowerPlatformConnectors)
    const distinctConnectorOps = toCountValue(capabilitiesCounts?.distinctPowerPlatformConnectorsOperations)
    const agentRowsStart = rows.length

    let operationCount = 0
    for (const connector of connectors) {
      const connectorId = getConnectorId(connector)
      const operations = asArray(connector.operations)

      for (const op of operations) {
        operationCount += 1
        const opId =
          op?.operationId ?? op?.OperationId ?? op?.operation ?? op?.id ?? op?.name ?? op?.operationName ?? '-'
        rows.push({
          agentName,
          agentId,
          environmentId,
          connectorId: connectorId ?? '-',
          operationId: String(opId),
          isEnabled: op?.isEnabled ?? null,
          usedAs: op?.usedAs ?? null,
          requiresEndUserConsent: op?.requiresEndUserConsent ?? null,
          whenCanBeUsed: op?.whenCanBeUsed ?? null,
          connectionProvider: op?.connectionProvider ?? null,
          connectionIdSharedByMaker: op?.connectionIdSharedByMaker ?? null,
          createdBy: op?.createdBy ?? null,
          distinctConnectors,
          distinctConnectorOps,
        })
      }
    }

    // Surface agents that have a capabilitiesCounts entry but no expanded operations
    // (e.g., older shapes or knowledge-only connectors) so admins can still see them.
    if (operationCount === 0 && (capabilitiesCounts || connectors.length > 0)) {
      rows.push({
        agentName,
        agentId,
        environmentId,
        connectorId: connectors.length > 0 ? getConnectorId(connectors[0]) ?? '-' : '-',
        operationId: '-',
        isEnabled: null,
        usedAs: null,
        requiresEndUserConsent: null,
        whenCanBeUsed: null,
        connectionProvider: null,
        connectionIdSharedByMaker: null,
        createdBy: null,
        distinctConnectors,
        distinctConnectorOps,
      })
    }

    const connectorShortfall = distinctConnectors != null && distinctConnectors > connectors.length
    const operationShortfall = distinctConnectorOps != null && distinctConnectorOps > operationCount
    const listTruncated = connectorShortfall || operationShortfall
      ? true
      : distinctConnectors == null || distinctConnectorOps == null ? null : false
    for (let index = agentRowsStart; index < rows.length; index += 1) {
      rows[index].listTruncated = listTruncated
    }
  }

  rows.sort((left, right) => {
    const agentCompare = String(left.agentName).localeCompare(String(right.agentName))
    if (agentCompare !== 0) return agentCompare
    const connectorCompare = String(left.connectorId).localeCompare(String(right.connectorId))
    if (connectorCompare !== 0) return connectorCompare
    return String(left.operationId).localeCompare(String(right.operationId))
  })

  return rows
}

async function buildAgentConnectorOperationsReport(ppToken: string) {
  const { allRows, truncated } = await fetchCopilotAgentRows(ppToken)
  const data = buildAgentConnectorOperationsAggregation(allRows)

  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Agent connector operations were aggregated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} agents. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

async function buildResourcesUsingConnectorReport(ppToken: string, connectorId: string | null) {
  if (!connectorId) {
    return {
      error: 'connectorId is required',
      data: [],
      count: 0,
      totalRecords: 0,
      skipToken: null,
      hasMore: false,
    }
  }

  const { allRows, truncated } = await fetchConnectorUsageResourceRows(ppToken)
  const data = buildResourcesUsingConnectorAggregation(allRows, connectorId)
  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated
      ? `Resources using ${connectorId} were calculated from the first ${CONNECTOR_USAGE_MAX_PAGES * CONNECTOR_USAGE_PAGE_SIZE} resources. Narrow the tenant inventory or rerun later for complete results.`
      : undefined,
  }
}

/**
 * Enrich owner data with display names from Microsoft Graph
 * @param {Array} data - The report data rows
 * @param {string} accessToken - Microsoft Graph access token
 * @returns {Promise<Array>} - Enriched data with display names
 */
async function enrichOwnerData<T extends InventoryRow>(data: T[], accessToken: string): Promise<T[]> {
  const systemOwnerMap: Record<string, string> = {}

  // Extract unique ownerGuids, filtering out empty/null values
  const ownerGuids = [...new Set(
    data
      .map((row: T) => row.ownerGuid)
      .filter((guid: unknown) => guid && guid !== '' && guid !== 'null' && guid !== 'undefined')
      .map((guid: unknown) => String(guid).toLowerCase())
  )]

  const graphLookupGuids = ownerGuids.filter((guid) => {
    if (SYSTEM_OWNER_GUIDS.has(guid)) {
      systemOwnerMap[guid] = 'SYSTEM'
      return false
    }
    return true
  })

  if (graphLookupGuids.length === 0) {
    logger.debug('[Inventory Report] No valid ownerGuids to enrich')
    return data.map((row) => ({
      ...row,
      ownerName: systemOwnerMap[String(row.ownerGuid || '').toLowerCase()] || row.ownerName || row.ownerGuid || '-',
    }))
  }

  logger.debug(`[Inventory Report] Enriching ${graphLookupGuids.length} unique owners with Graph API`)

  // Fetch user display names from Microsoft Graph using batch API
  const userDisplayNames = {
    ...systemOwnerMap,
    ...(await fetchUserDisplayNames(graphLookupGuids, accessToken)),
  }

  // Map display names back to the data
  const enrichedData = data.map((row: T) => ({
    ...row,
    ownerName: userDisplayNames[String(row.ownerGuid || '').toLowerCase()] || row.ownerName || row.ownerGuid || '-'
  }))

  return enrichedData
}

/**
 * Resolve the Entra object IDs on Copilot Studio agent inventory rows
 * (`ownerGuid` and `createdByGuid`) into display names, so admins see people
 * instead of GUIDs. Failures are non-fatal — rows keep their raw GUIDs.
 */
async function enrichAgentPrincipals<T extends InventoryRow>(data: T[], accessToken: string): Promise<T[]> {
  const isGuid = (value: unknown): value is string =>
    typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

  const guids = new Set<string>()
  for (const row of data) {
    for (const key of ['ownerGuid', 'createdByGuid']) {
      const value = row[key]
      if (!isGuid(value)) continue
      const normalized = value.toLowerCase()
      if (SYSTEM_OWNER_GUIDS.has(normalized)) continue
      guids.add(normalized)
    }
  }

  const displayNames = guids.size > 0 ? await fetchUserDisplayNames([...guids], accessToken) : {}
  const resolve = (value: unknown) => {
    if (!isGuid(value)) return value ?? null
    const normalized = value.toLowerCase()
    if (SYSTEM_OWNER_GUIDS.has(normalized)) return 'SYSTEM'
    return displayNames[normalized] || value
  }

  return data.map((row: T) => ({
    ...row,
    ownerName: resolve(row.ownerGuid),
    createdByName: resolve(row.createdByGuid),
  }))
}

/**
 * Resolve properties.createdBy GUIDs on the top-creators report into display
 * names. Kept separate from enrichAgentPrincipals() so the report does not gain
 * an always-empty ownerName column.
 */
async function enrichCreatorNames<T extends InventoryRow>(data: T[], accessToken: string): Promise<T[]> {
  const guids = new Set<string>()
  for (const row of data) {
    const value = row.createdByGuid
    if (typeof value !== 'string' || !GUID_RE.test(value)) continue
    const normalized = value.toLowerCase()
    if (SYSTEM_OWNER_GUIDS.has(normalized)) continue
    guids.add(normalized)
  }

  const displayNames = guids.size > 0 ? await fetchUserDisplayNames([...guids], accessToken) : {}

  return data.map((row: T) => {
    const value = typeof row.createdByGuid === 'string' ? row.createdByGuid.toLowerCase() : ''
    return {
      ...row,
      createdByName: SYSTEM_OWNER_GUIDS.has(value)
        ? 'SYSTEM'
        : displayNames[value] || row.createdByGuid || '-',
    }
  })
}

/**
 * Fetch user display names from Microsoft Graph in batches
 * @param {string[]} userIds - Array of Entra Object IDs
 * @param {string} accessToken - Microsoft Graph access token
 * @returns {Promise<Object>} - Map of userId to displayName
 */
async function fetchUserDisplayNames(userIds: string[], accessToken: string) {
  const displayNames: Record<string, string> = {}
  
  // Microsoft Graph batch API supports up to 20 requests per batch
  const BATCH_SIZE = 20
  
  for (let i = 0; i < userIds.length; i += BATCH_SIZE) {
    const batch = userIds.slice(i, i + BATCH_SIZE)
    
    // Build batch request
    const requests = batch.map((userId: string, index: number) => ({
      id: String(index),
      method: 'GET',
      url: `/users/${userId}?$select=id,displayName,userPrincipalName`
    }))

    try {
      const response = await fetch('https://graph.microsoft.com/v1.0/$batch', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ requests })
      })

      if (!response.ok) {
        console.error(`[Inventory Report] Graph batch request failed: ${response.status}`)
        continue
      }

      const batchResult = await response.json() as { responses?: Array<{ id: string; status: number; body?: { id?: string; displayName?: string; userPrincipalName?: string } }> }
      
      // Process batch responses
      for (const batchResponse of batchResult.responses ?? []) {
        if (batchResponse.status === 200 && batchResponse.body) {
          const user = batchResponse.body
          if (user.id) displayNames[user.id] = user.displayName || user.userPrincipalName || user.id
        } else {
          // Handle failed individual requests
          const userId = batch[parseInt(batchResponse.id)]
          console.warn(`[Inventory Report] Failed to fetch user ${userId}: ${batchResponse.status}`)
        }
      }
    } catch (error) {
      console.error('[Inventory Report] Error in batch request:', error)
    }
  }

  return displayNames
}

// Resource types eligible for Last Used activity tracking.
// Source: Power Platform Inventory "Last Used" feature (microsoft.powerplatformusage/usages).
const LAST_USED_RESOURCE_TYPES = [
  "'microsoft.powerapps/canvasapps'",
  "'microsoft.powerapps/modeldrivenapps'",
  "'microsoft.powerapps/codeapps'",
  "'microsoft.powerapps/apps'",
  "'microsoft.powerautomate/cloudflows'",
  "'microsoft.powerautomate/agentflows'",
  "'microsoft.powerautomate/m365agentflows'",
  "'microsoft.copilotstudio/agents'",
]

const LAST_USED_REPORT_IDS = new Set([
  'last-used-stale',
  'last-used-active',
  'last-used-stale-by-type',
  'last-used-stale-by-environment',
])

// Reports whose result set is aggregated in JS after paging the Resource Query
// API, because the clause engine has no equivalent operator (bare `count`,
// `case`, `isempty` on a dynamic field).
const JS_AGGREGATED_REPORT_IDS = new Set([
  'total-resource-count',
  'resource-count-by-environment',
  'agents-by-harness',
  'connector-count-per-resource',
  'environments-without-group',
  'connector-catalog',
  'deprecated-connectors',
  'flow-triggers',
  'http-request-trigger-flows',
  'quarantined-resources',
])

// Reports whose query is built per request from a caller-supplied parameter.
const PARAMETERIZED_REPORT_IDS = new Set(['agent-lookup'])

// Right-side table for joining inventory rows with their usage records.
// Each inventory resource has at most one usage record (name = 'default'),
// joined by usageResourceId (properties.resourceId on the usage row) == name (the inventory resource GUID).
function buildUsageRightTable(): InventoryQuery {
  return {
    TableName: 'PowerPlatformResources',
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerplatformusage/usages'"],
      },
      {
        $type: 'project',
        FieldList: [
          'usageResourceId = tostring(properties.resourceId)',
          'lastUsed = todatetime(properties.lastUsed)',
        ],
      },
    ],
  }
}

function buildLastUsedQuery(reportId: string, days: number): InventoryQuery | null {
  const cutoff = `ago(${days}d)`
  const usageRightTable = buildUsageRightTable()

  switch (reportId) {
    case 'last-used-stale': {
      // Stale = no usage record (left-outer null) OR lastUsed older than cutoff.
      // We coalesce null lastUsed to an ancient date so a single `<` filter catches both.
      return {
        TableName: 'PowerPlatformResources',
        Options: { Top: 100 },
        Clauses: [
          {
            $type: 'where',
            FieldName: 'type',
            Operator: 'in~',
            Values: LAST_USED_RESOURCE_TYPES,
          },
          {
            $type: 'join',
            JoinKind: 'leftouter',
            RightTable: usageRightTable,
            LeftColumnName: 'name',
            RightColumnName: 'usageResourceId',
          },
          {
            $type: 'extend',
            FieldName: 'lastUsedSortable',
            Expression: 'coalesce(lastUsed, datetime(1970-01-01))',
          },
          {
            $type: 'where',
            FieldName: 'lastUsedSortable',
            Operator: '<',
            Values: [cutoff],
          },
          {
            $type: 'extend',
            FieldName: 'ownerGuid',
            Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))',
          },
          {
            $type: 'extend',
            FieldName: 'ownerDisplayName',
            Expression:
              'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))',
          },
          {
            $type: 'project',
            FieldList: [
              'resourceName = tostring(properties.displayName)',
              'resourceId = name',
              'resourceType = type',
              'environmentId = tostring(properties.environmentId)',
              'ownerGuid',
              'ownerName = ownerDisplayName',
              'lastUsed',
            ],
          },
          {
            $type: 'orderby',
            FieldNamesAscDesc: { 'todatetime(lastUsed)': 'asc' },
          },
        ],
      }
    }
    case 'last-used-active': {
      // Inner join: only resources with a usage record whose lastUsed is within the window.
      return {
        TableName: 'PowerPlatformResources',
        Options: { Top: 100 },
        Clauses: [
          {
            $type: 'where',
            FieldName: 'type',
            Operator: 'in~',
            Values: LAST_USED_RESOURCE_TYPES,
          },
          {
            $type: 'join',
            JoinKind: 'inner',
            RightTable: usageRightTable,
            LeftColumnName: 'name',
            RightColumnName: 'usageResourceId',
          },
          {
            $type: 'where',
            FieldName: 'lastUsed',
            Operator: '>=',
            Values: [cutoff],
          },
          {
            $type: 'project',
            FieldList: [
              'resourceName = tostring(properties.displayName)',
              'resourceId = name',
              'resourceType = type',
              'environmentId = tostring(properties.environmentId)',
              'lastUsed',
            ],
          },
          {
            $type: 'orderby',
            FieldNamesAscDesc: { 'todatetime(lastUsed)': 'desc' },
          },
        ],
      }
    }
    case 'last-used-stale-by-type': {
      // Count of stale resources grouped by resource type.
      return {
        TableName: 'PowerPlatformResources',
        Options: { Top: 100 },
        Clauses: [
          {
            $type: 'where',
            FieldName: 'type',
            Operator: 'in~',
            Values: LAST_USED_RESOURCE_TYPES,
          },
          {
            $type: 'join',
            JoinKind: 'leftouter',
            RightTable: usageRightTable,
            LeftColumnName: 'name',
            RightColumnName: 'usageResourceId',
          },
          {
            $type: 'extend',
            FieldName: 'lastUsedSortable',
            Expression: 'coalesce(lastUsed, datetime(1970-01-01))',
          },
          {
            $type: 'where',
            FieldName: 'lastUsedSortable',
            Operator: '<',
            Values: [cutoff],
          },
          {
            $type: 'summarize',
            SummarizeClauseExpression: {
              OperatorName: 'count',
              OperatorFieldName: 'staleResources',
              FieldList: ['type'],
            },
          },
          {
            $type: 'orderby',
            FieldNamesAscDesc: { 'tolong(staleResources)': 'desc' },
          },
        ],
      }
    }
    case 'last-used-stale-by-environment': {
      // Count of stale resources grouped by environment.
      return {
        TableName: 'PowerPlatformResources',
        Options: { Top: 100 },
        Clauses: [
          {
            $type: 'where',
            FieldName: 'type',
            Operator: 'in~',
            Values: LAST_USED_RESOURCE_TYPES,
          },
          {
            $type: 'join',
            JoinKind: 'leftouter',
            RightTable: usageRightTable,
            LeftColumnName: 'name',
            RightColumnName: 'usageResourceId',
          },
          {
            $type: 'extend',
            FieldName: 'lastUsedSortable',
            Expression: 'coalesce(lastUsed, datetime(1970-01-01))',
          },
          {
            $type: 'where',
            FieldName: 'lastUsedSortable',
            Operator: '<',
            Values: [cutoff],
          },
          {
            $type: 'extend',
            FieldName: 'environmentId',
            Expression: 'tostring(properties.environmentId)',
          },
          {
            $type: 'summarize',
            SummarizeClauseExpression: {
              OperatorName: 'count',
              OperatorFieldName: 'staleResources',
              FieldList: ['environmentId'],
            },
          },
          {
            $type: 'orderby',
            FieldNamesAscDesc: { 'tolong(staleResources)': 'desc' },
          },
        ],
      }
    }
    default:
      return null
  }
}

/**
 * Page an arbitrary inventory query through the Resource Query API and return
 * every row, stopping at `maxPages` so a very large tenant cannot hang the
 * request. Mirrors fetchConnectorUsageResourceRows() but takes the clause list
 * from the caller so aggregation-style reports can share one pager.
 */
async function fetchInventoryRows(
  ppToken: string,
  clauses: Array<Record<string, unknown>>,
  {
    pageSize = CONNECTOR_USAGE_PAGE_SIZE,
    maxPages = CONNECTOR_USAGE_MAX_PAGES,
    label = 'inventory',
  }: { pageSize?: number; maxPages?: number; label?: string } = {}
) {
  const allRows: InventoryRow[] = []
  let skipToken: string | null = null
  let pageCount = 0
  let truncated = false

  do {
    const query = {
      TableName: 'PowerPlatformResources',
      Options: {
        Top: pageSize,
        ...(skipToken ? { SkipToken: skipToken } : {}),
      },
      Clauses: clauses,
    }

    const response = await fetchWithRetry(
      INVENTORY_QUERY_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ppToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(query),
      },
      { timeoutMs: 20000, maxRetries: 2 }
    )

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Failed to fetch ${label} data: ${response.status} ${errorText}`)
    }

    const page = await response.json() as InventoryListResponse
    const pageRows = Array.isArray(page?.data) ? page.data : Array.isArray(page?.value) ? page.value : []
    allRows.push(...pageRows)
    skipToken = page?.skipToken || null
    pageCount += 1
    truncated = !!skipToken && pageCount >= maxPages
  } while (skipToken && pageCount < maxPages)

  return { allRows, truncated }
}

/** Shape a JS-aggregated report the same way the paged reports are shaped. */
function aggregatedReportResult(data: InventoryRow[], truncated: boolean, warning: string) {
  return {
    count: data.length,
    data,
    totalRecords: data.length,
    resultTruncated: truncated,
    skipToken: null,
    pageSize: data.length,
    hasMore: false,
    warning: truncated ? warning : undefined,
  }
}

function toStringValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

/** Environment id -> {name, type, region} lookup, used to label aggregate rows. */
async function fetchEnvironmentLookup(ppToken: string) {
  const { allRows } = await fetchInventoryRows(
    ppToken,
    [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: [`'${ENVIRONMENT_RESOURCE_TYPE}'`],
      },
      {
        $type: 'project',
        FieldList: [
          'environmentGuid = tolower(name)',
          'environmentName = properties.displayName',
          'environmentType = properties.environmentType',
          'environmentRegion = location',
          'isManagedEnvironment = properties.isManaged',
          'environmentGroupId = tostring(properties.environmentGroupId)',
          'environmentGroup = tostring(properties.environmentGroup)',
        ],
      },
    ],
    { pageSize: 1000, maxPages: 5, label: 'environment' }
  )

  const lookup = new Map<string, InventoryRow>()
  for (const row of allRows) {
    const guid = toStringValue(row.environmentGuid).toLowerCase()
    if (guid) lookup.set(guid, row)
  }
  return { lookup, rows: allRows }
}

/**
 * Doc parity: "Total count of all resources".
 * The Resource Query clause engine requires a group-by field on `summarize`, so
 * the total is summed from the per-type counts rather than a bare `| count`.
 * Source: https://learn.microsoft.com/en-us/power-platform/admin/inventory-sample-queries
 */
async function buildTotalResourceCountReport(ppToken: string) {
  const { allRows, truncated } = await fetchInventoryRows(
    ppToken,
    [
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'resourceCount',
          FieldList: ['type'],
        },
      },
    ],
    { pageSize: 1000, maxPages: 5, label: 'total resource count' }
  )

  const totalResources = allRows.reduce((sum, row) => sum + (toCountValue(row.resourceCount) ?? 0), 0)
  const data: InventoryRow[] = [
    {
      scope: 'All Power Platform resources',
      distinctResourceTypes: allRows.length,
      totalResources,
    },
  ]

  return aggregatedReportResult(
    data,
    truncated,
    'The type breakdown was truncated, so the total is a lower bound. Rerun later for a complete count.'
  )
}

/**
 * Doc parity: "Counts by environment", with the environment display name, type
 * and region joined in so the result is readable without a second lookup.
 */
async function buildResourceCountByEnvironmentReport(ppToken: string) {
  const [{ allRows: countRows, truncated }, { lookup }] = await Promise.all([
    fetchInventoryRows(
      ppToken,
      [
        {
          $type: 'extend',
          FieldName: 'environmentId',
          Expression: 'tostring(properties.environmentId)',
        },
        {
          $type: 'summarize',
          SummarizeClauseExpression: {
            OperatorName: 'count',
            OperatorFieldName: 'resourceCount',
            FieldList: ['environmentId'],
          },
        },
      ],
      { pageSize: 1000, maxPages: 5, label: 'resource count by environment' }
    ),
    fetchEnvironmentLookup(ppToken),
  ])

  const data = countRows
    .map((row) => {
      const environmentId = toStringValue(row.environmentId)
      const environment = lookup.get(environmentId.toLowerCase())
      return {
        environmentName: environment?.environmentName ?? (environmentId ? null : 'Tenant-level (no environment)'),
        environmentId: environmentId || null,
        environmentType: environment?.environmentType ?? null,
        environmentRegion: environment?.environmentRegion ?? null,
        isManagedEnvironment: environment?.isManagedEnvironment ?? null,
        resourceCount: toCountValue(row.resourceCount) ?? 0,
      }
    })
    .sort((a, b) => b.resourceCount - a.resourceCount)

  return aggregatedReportResult(
    data,
    truncated,
    'Environment counts were truncated. Rerun later for complete results.'
  )
}

/**
 * Doc parity: "Count agents by harness" — GitHub Copilot, Copilot Chat, or
 * Standard. Reported `properties.harness` wins; otherwise the doc's KQL
 * `case()` derivation runs in JS (the Resource Query clause engine has no case
 * operator). `derivedAgentCount` shows how many agents in each row were derived.
 */
async function buildAgentsByHarnessReport(ppToken: string) {
  const { allRows, truncated } = await fetchInventoryRows(
    ppToken,
    [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.copilotstudio/agents'"],
      },
      {
        $type: 'project',
        FieldList: [
          'harness = tostring(properties.harness)',
          'isCLIAgent = properties.isCLIAgent',
          'model = tostring(properties.model)',
          'createdIn = tostring(properties.createdIn)',
        ],
      },
    ],
    { label: 'agent harness' }
  )

  const tallies = new Map<string, { agentCount: number; derivedAgentCount: number }>([
    ['GitHub Copilot', { agentCount: 0, derivedAgentCount: 0 }],
    ['Copilot Chat', { agentCount: 0, derivedAgentCount: 0 }],
    ['Standard', { agentCount: 0, derivedAgentCount: 0 }],
  ])

  for (const row of allRows) {
    const harness = resolveAgentHarness(row)
    const tally = tallies.get(harness.value) ?? { agentCount: 0, derivedAgentCount: 0 }
    tally.agentCount += 1
    if (harness.derived) tally.derivedAgentCount += 1
    tallies.set(harness.value, tally)
  }

  const total = allRows.length
  const data = [...tallies.entries()]
    .map(([harness, { agentCount, derivedAgentCount }]) => ({
      harness,
      agentCount,
      derivedAgentCount,
      sharePercent: total > 0 ? Math.round((agentCount / total) * 100) : 0,
    }))
    .sort((a, b) => b.agentCount - a.agentCount)

  return aggregatedReportResult(
    data,
    truncated,
    'Agent paging stopped at the page limit; harness counts may be partial.'
  )
}

/** Doc parity: "Find all environments that are not governed by an environment group". */
async function buildEnvironmentsWithoutGroupReport(ppToken: string) {
  const { rows } = await fetchEnvironmentLookup(ppToken)

  const data = rows
    .filter((row) => !toStringValue(row.environmentGroupId) && !toStringValue(row.environmentGroup))
    .map((row) => ({
      environmentName: row.environmentName ?? null,
      environmentId: row.environmentGuid ?? null,
      environmentType: row.environmentType ?? null,
      environmentRegion: row.environmentRegion ?? null,
      isManagedEnvironment: row.isManagedEnvironment ?? null,
    }))
    .sort((a, b) => toStringValue(a.environmentName).localeCompare(toStringValue(b.environmentName)))

  return aggregatedReportResult(data, false, '')
}

/**
 * Tenant connector catalog (microsoft.powerplatformconnector/connectors).
 * `deprecatedOnly` narrows the same fetch to connectors Microsoft has marked
 * deprecated, which is the list an admin needs for migration planning.
 */
async function buildConnectorCatalogReport(ppToken: string, { deprecatedOnly = false } = {}) {
  const { allRows, truncated } = await fetchInventoryRows(
    ppToken,
    [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: [`'${CONNECTOR_CATALOG_RESOURCE_TYPE}'`],
      },
      {
        $type: 'project',
        FieldList: [
          'connectorName = properties.displayName',
          'connectorId = tostring(properties.connectorId)',
          'description = tostring(properties.description)',
          'publisher = tostring(properties.publisher)',
          'tier = tostring(properties.tier)',
          'releaseTag = tostring(properties.releaseTag)',
          'isDeprecated = properties.isDeprecated',
          'operations = properties.operations',
        ],
      },
    ],
    { label: 'connector catalog' }
  )

  const data = allRows
    .map((row) => ({
      connectorName: row.connectorName ?? null,
      connectorId: row.connectorId ?? null,
      description: row.description ?? null,
      publisher: row.publisher ?? null,
      tier: row.tier ?? null,
      releaseTag: row.releaseTag ?? null,
      isDeprecated: toOptionalBool(row.isDeprecated),
      operationCount: Array.isArray(row.operations) ? row.operations.length : null,
    }))
    .filter((row) => (deprecatedOnly ? row.isDeprecated === true : true))
    .sort((a, b) => toStringValue(a.connectorName).localeCompare(toStringValue(b.connectorName)))

  return aggregatedReportResult(
    data,
    truncated,
    'The connector catalog was truncated. Rerun later for complete results.'
  )
}

/**
 * Which connector + operation starts each flow, from properties.trigger and
 * properties.triggerOperation. Flows with a non-connector trigger (recurrence,
 * manual, HTTP request) report an empty trigger and are grouped as "Built-in".
 */
async function buildFlowTriggersReport(ppToken: string) {
  const { allRows, truncated } = await fetchInventoryRows(
    ppToken,
    [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: 'in~',
        Values: FLOW_RESOURCE_TYPES.map((type) => `'${type}'`),
      },
      ...FLOW_TRIGGER_EXTEND_CLAUSES,
      {
        $type: 'project',
        FieldList: ['type', ...FLOW_TRIGGER_PROJECTIONS],
      },
    ],
    { label: 'flow trigger' }
  )

  const tallies = new Map<string, InventoryRow & { flowCount: number }>()
  for (const row of allRows) {
    const trigger = toStringValue(row.trigger) || 'Built-in (non-connector trigger)'
    const triggerOperation = toStringValue(row.triggerOperation) || '—'
    const triggerType = toStringValue(row.triggerType) || '—'
    const resourceType = toStringValue(row.type)
    const key = `${resourceType}|${trigger}|${triggerOperation}|${triggerType}`
    const existing = tallies.get(key)
    if (existing) {
      existing.flowCount += 1
    } else {
      tallies.set(key, { resourceType, trigger, triggerOperation, triggerType, flowCount: 1 })
    }
  }

  const data = [...tallies.values()].sort((a, b) => b.flowCount - a.flowCount)

  return aggregatedReportResult(
    data,
    truncated,
    'Flow paging stopped at the page limit; trigger counts may be partial.'
  )
}

const HTTP_TRIGGER_MAX_ENVIRONMENTS = 100
const HTTP_TRIGGER_MAX_PAGES_PER_ENVIRONMENT = 10
const HTTP_TRIGGER_ENVIRONMENT_CONCURRENCY = 4

const HTTP_TRIGGER_ENVIRONMENT_ID_RE =
  /^(Default-)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

function hasUrlCredentials(value: string) {
  try {
    const parsed = new URL(value)
    return parsed.username !== '' || parsed.password !== ''
  } catch {
    return true
  }
}

/**
 * Cloud flows started by "When an HTTP request is received". The Resource Query
 * inventory does not expose built-in trigger types, so this reads each
 * environment's cloud flows from the Power Platform API. That API returns flat
 * Dataverse workflow items whose `definition` field holds the clientdata JSON;
 * extractCloudFlowTriggers also accepts the legacy `properties.definition`
 * envelope. Each HTTP-triggered flow is a callable endpoint, so the list doubles
 * as a review inventory for authentication and sharing. A flow with no HTTP
 * trigger counts as unclassified (partial result) when it has no readable
 * triggers or any trigger lacks a readable type or Request kind; only flows whose
 * triggers are all definitively non-HTTP are excluded silently.
 */
async function buildHttpRequestTriggerFlowsReport(ppToken: string) {
  const { rows: environments } = await fetchEnvironmentLookup(ppToken)

  const targets = environments.slice(0, HTTP_TRIGGER_MAX_ENVIRONMENTS)
  let truncated = environments.length > targets.length
  let failedEnvironments = 0
  let unavailableEnvironments = 0
  let deniedEnvironments = 0
  let unclassifiedFlows = 0
  const rows: InventoryRow[] = []

  await mapWithConcurrency(targets, HTTP_TRIGGER_ENVIRONMENT_CONCURRENCY, async (environment) => {
    // The inventory lookup lowercases the name, so restore the canonical "Default-" casing.
    const idMatch = HTTP_TRIGGER_ENVIRONMENT_ID_RE.exec(toStringValue(environment.environmentGuid).trim())
    if (!idMatch) {
      failedEnvironments += 1
      return
    }
    const environmentId = `${idMatch[1] ? 'Default-' : ''}${idMatch[2].toLowerCase()}`

    const collectionUrl = `${POWER_PLATFORM_API_URL}/powerautomate/environments/${encodeURIComponent(environmentId)}/cloudFlows`
    let url: string | null = `${collectionUrl}?api-version=2024-10-01`
    let pages = 0

    try {
      while (url) {
        if (pages >= HTTP_TRIGGER_MAX_PAGES_PER_ENVIRONMENT) {
          truncated = true
          break
        }
        pages += 1

        const response: Response = await fetchWithThrottleRetry(url, {
          headers: { Authorization: `Bearer ${ppToken}`, Accept: 'application/json' },
        }, { maxAttempts: 3, maxDelayMs: 10_000, label: 'power-platform-cloud-flows', recordDiagnostics: false })
        if (response.status === 204) break
        if (response.status === 401) {
          throw new DelegatedAuthRequiredError('token_expired')
        }
        if (response.status === 403) {
          deniedEnvironments += 1
          return
        }
        if (response.status === 404) {
          // No Dataverse database, a disabled environment, or one deleted since the inventory ran.
          unavailableEnvironments += 1
          return
        }
        if (!response.ok) {
          failedEnvironments += 1
          return
        }

        const body = (await response.json()) as InventoryListResponse
        for (const flow of Array.isArray(body.value) ? body.value : []) {
          const triggers = extractCloudFlowTriggers(flow)
          if (triggers.length === 0) {
            unclassifiedFlows += 1
            continue
          }
          const match = triggers.find(({ trigger }) => isHttpRequestTrigger(trigger))
          if (!match) {
            // A trigger with no readable type or Request kind may still be HTTP, so it is not a known exclusion.
            if (triggers.some(({ trigger }) => !isDefinitelyNotHttpTrigger(trigger))) unclassifiedFlows += 1
            continue
          }

          // Flat Dataverse items carry workflowId/createdBy/stateCode; the legacy envelope uses properties.*.
          const properties = parseProperties(flow.properties)
          const creator = parseProperties(properties.creator)
          rows.push({
            flowName:
              toStringValue(properties.displayName) || toStringValue(flow.name) || toStringValue(flow.workflowId) || '-',
            flowId:
              toStringValue(flow.workflowId) ||
              toStringValue(flow.resourceId) ||
              (flow.properties ? toStringValue(flow.name) : '') ||
              null,
            environmentName: toStringValue(environment.environmentName) || environmentId,
            environmentId,
            state: properties.state ?? describeWorkflowState(flow.stateCode),
            triggerName: match.key,
            creatorId: toStringValue(creator.userId) || toStringValue(flow.createdBy) || null,
            createdOn: properties.createdTime ?? flow.createdOn ?? null,
            modifiedOn: properties.lastModifiedTime ?? flow.modifiedOn ?? null,
          })
        }

        // The bearer token is forwarded, so only follow the exact collection for this environment.
        const next = toStringValue(body.nextLink)
        if (!next) {
          url = null
        } else if (isSameCollectionUrl(collectionUrl, next) && !hasUrlCredentials(next)) {
          url = next
        } else {
          failedEnvironments += 1
          url = null
        }
      }
    } catch (error) {
      // Never convert an expired or consent-gated delegated session into a partial result.
      if (error instanceof DelegatedAuthRequiredError) throw error
      failedEnvironments += 1
    }
  })

  rows.sort(
    (a, b) =>
      toStringValue(a.environmentName).localeCompare(toStringValue(b.environmentName)) ||
      toStringValue(a.flowName).localeCompare(toStringValue(b.flowName))
  )

  const incomplete =
    truncated ||
    failedEnvironments > 0 ||
    unavailableEnvironments > 0 ||
    deniedEnvironments > 0 ||
    unclassifiedFlows > 0
  const causes: string[] = []
  if (failedEnvironments > 0) {
    causes.push(`${failedEnvironments} environment(s) could not be fully read`)
  }
  if (unavailableEnvironments > 0) {
    causes.push(
      `${unavailableEnvironments} environment(s) were skipped because the cloud flow API reported no Dataverse database, a disabled environment, or an environment that no longer exists`
    )
  }
  if (deniedEnvironments > 0) {
    causes.push(`${deniedEnvironments} environment(s) were skipped because access was denied`)
  }
  if (truncated) causes.push('environment or flow paging stopped at a limit')
  if (unclassifiedFlows > 0) {
    causes.push(`${unclassifiedFlows} flow(s) could not be classified because their trigger metadata is missing or malformed`)
  }
  const warning = `${causes.join('; ')}. This list is partial.`

  return aggregatedReportResult(rows, incomplete, warning)
}

/**
 * Apps that Microsoft has quarantined (blocked from running).
 *
 * The filter runs in JS rather than as a `where` clause: the Resource Query
 * engine coerces tobool() results to 0/1 (see the note on the copilot-agents
 * projection), so `where tobool(properties.isQuarantined) == true` cannot be
 * relied on. toOptionalBool() already normalizes every shape the proxy emits.
 */
async function buildQuarantinedResourcesReport(ppToken: string, accessToken?: string | null) {
  const { allRows, truncated } = await fetchInventoryRows(
    ppToken,
    [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: 'in~',
        Values: QUARANTINE_CAPABLE_TYPES.map((type) => `'${type}'`),
      },
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))',
      },
      {
        $type: 'project',
        FieldList: [
          'displayName = properties.displayName',
          'resourceId = name',
          'type',
          'environmentId = tostring(properties.environmentId)',
          'ownerGuid',
          'createdAt = properties.createdAt',
          'lastModifiedAt = properties.lastModifiedAt',
          'isQuarantined = properties.isQuarantined',
        ],
      },
    ],
    { label: 'quarantined app' }
  )

  const data = allRows
    .filter((row) => toOptionalBool(row.isQuarantined) === true)
    .map((row) => ({
      displayName: row.displayName ?? null,
      resourceId: row.resourceId ?? null,
      type: row.type ?? null,
      environmentId: row.environmentId ?? null,
      ownerGuid: row.ownerGuid ?? null,
      ownerName: null,
      createdAt: row.createdAt ?? null,
      lastModifiedAt: formatFriendlyDateTime(row.lastModifiedAt),
    }))

  let enriched: InventoryRow[] = data
  try {
    if (accessToken) enriched = await enrichOwnerData(data, accessToken)
  } catch (enrichError) {
    console.error('[Inventory Report] Failed to enrich owner data:', enrichError)
  }

  return aggregatedReportResult(
    enriched,
    truncated,
    'App paging stopped at the page limit; some quarantined apps may be missing.'
  )
}

/**
 * Doc parity: "Items created in the past 24 hours", generalized to a selectable
 * window so the same report answers 24 hours, 7 days, or 90 days.
 */
function buildRecentResourcesQuery(days: number): InventoryQuery {
  const base = reportQueries['recent-resources']
  return {
    ...base,
    Clauses: base.Clauses.map((clause) =>
      clause.$type === 'where' && clause.FieldName === 'createdDate'
        ? { ...clause, Values: [`datetime_add('day', -${days}, now())`] }
        : clause
    ),
  }
}

/**
 * Doc parity: "Find a single agent in the tenant". Reuses the full
 * `copilot-agents` projection so the lookup returns the complete agent record
 * rather than a stripped-down row.
 */
function buildAgentLookupQuery(agentId: string): InventoryQuery {
  const base = reportQueries['copilot-agents']
  return {
    ...base,
    Options: { Top: 1 },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'name',
        Operator: '==',
        Values: [`'${agentId}'`],
      },
      ...base.Clauses,
    ],
  }
}

// Report query definitions based on Microsoft documentation
const reportQueries: Record<string, InventoryQuery> = {
  'resource-by-type-location': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'resourceCount',
          FieldList: ['type', 'location']
        }
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tolong(resourceCount)': 'desc'
        }
      }
    ]
  },
  // Doc parity: "Total counts by resource type".
  'resource-count-by-type': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'resourceCount',
          FieldList: ['type']
        }
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tolong(resourceCount)': 'desc'
        }
      }
    ]
  },
  // Doc parity: "Counts by region".
  'resource-count-by-region': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'resourceCount',
          FieldList: ['location']
        }
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tolong(resourceCount)': 'desc'
        }
      }
    ]
  },
  // Top creators by item count, using properties.createdBy rather than
  // properties.ownerId — ownership can be transferred, authorship cannot.
  // `createdByGuid` is resolved to a display name by enrichAgentPrincipals().
  'top-creators': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'extend',
        FieldName: 'createdByGuid',
        Expression: 'tostring(properties.createdBy)'
      },
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'resourceCount',
          FieldList: ['createdByGuid', 'type']
        }
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tolong(resourceCount)': 'desc'
        }
      }
    ]
  },
  // Apps Microsoft has quarantined (blocked from running) — a security review queue.
  // NOTE: the isQuarantined filter is applied in JS by buildQuarantinedResourcesReport()
  // because the clause engine coerces tobool() to 0/1. This entry only needs to
  // exist so the reportId passes validation.
  'quarantined-resources': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: 'in~',
        Values: QUARANTINE_CAPABLE_TYPES.map((type) => `'${type}'`)
      }
    ]
  },
  // Environment estate shape: how many environments of each type, split by
  // whether they are Managed Environments.
  'environments-by-type': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: [`'${ENVIRONMENT_RESOURCE_TYPE}'`]
      },
      {
        $type: 'extend',
        FieldName: 'environmentType',
        Expression: 'tostring(properties.environmentType)'
      },
      {
        $type: 'extend',
        FieldName: 'isManagedEnvironment',
        Expression: 'tostring(properties.isManaged)'
      },
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'environmentCount',
          FieldList: ['environmentType', 'isManagedEnvironment']
        }
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tolong(environmentCount)': 'desc'
        }
      }
    ]
  },
  // Code app adoption split: byocApp (code apps) vs vibeApp (vibe apps).
  'code-apps-by-subtype': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerapps/codeapps'"]
      },
      {
        $type: 'extend',
        FieldName: 'subType',
        Expression: 'tostring(properties.subType)'
      },
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'appCount',
          FieldList: ['subType', 'location']
        }
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tolong(appCount)': 'desc'
        }
      }
    ]
  },
  'canvas-apps': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerapps/canvasapps'"]
      },
      LAST_USED_JOIN_CLAUSE,
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))'
      },
      {
        $type: 'extend',
        FieldName: 'ownerDisplayName',
        Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))'
      },
      {
        $type: 'project',
        FieldList: [
          'displayName = properties.displayName',
          'location',
          'createdAt = properties.createdAt',
          'environmentId = properties.environmentId',
          'ownerName = ownerDisplayName',
          'lastUsed'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(createdAt)': 'desc'
        }
      },
      {
        $type: 'take',
        TakeCount: 100
      }
    ]
  },
  'recent-resources': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'extend',
        FieldName: 'createdDate',
        Expression: 'todatetime(properties.createdAt)'
      },
      {
        $type: 'extend',
        FieldName: 'ownerDisplayName',
        Expression: 'tostring(properties["owner"]["displayName"])'
      },
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))'
      },
      {
        $type: 'where',
        FieldName: 'createdDate',
        Operator: '>=',
        Values: ["datetime_add('day', -30, now())"]
      },
      {
        $type: 'project',
        FieldList: [
          'name',
          'type',
          'displayName = properties.displayName',
          'createdDate',
          'ownerGuid',
          'ownerName = ownerDisplayName',
          'environmentId = properties.environmentId'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'todatetime(createdDate)': 'desc'
        }
      }
    ]
  },
  'resources-by-owner': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))'
      },
      {
        $type: 'extend',
        FieldName: 'ownerName',
        Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))'
      },
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'resourceCount',
          FieldList: ['ownerGuid', 'ownerName', 'type']
        }
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tolong(resourceCount)': 'desc'
        }
      }
    ]
  },
  'environment-resources': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'extend',
        FieldName: 'joinKey',
        Expression: 'tolower(tostring(properties.environmentId))'
      },
      {
        $type: 'join',
        JoinKind: 'leftouter',
        RightTable: {
          TableName: 'PowerPlatformResources',
          Clauses: [
            {
              $type: 'where',
              FieldName: 'type',
              Operator: '==',
              Values: ["'microsoft.powerplatform/environments'"]
            },
            {
              $type: 'project',
              FieldList: [
                'joinKey = tolower(name)',
                'environmentName = properties.displayName',
                'environmentRegion = location',
                'environmentType = properties.environmentType',
                'isManagedEnvironment = properties.isManaged'
              ]
            }
          ]
        },
        LeftColumnName: 'joinKey',
        RightColumnName: 'joinKey'
      },
      {
        $type: 'where',
        FieldName: 'type',
        Operator: 'in~',
        Values: [
          "'microsoft.powerapps/canvasapps'",
          "'microsoft.powerapps/modeldrivenapps'",
          "'microsoft.powerapps/codeapps'",
          "'microsoft.powerapps/apps'",
          "'microsoft.powerautomate/cloudflows'",
          "'microsoft.powerautomate/agentflows'",
          "'microsoft.powerautomate/m365agentflows'",
          "'microsoft.copilotstudio/agents'"
        ]
      },
      {
        $type: 'project',
        FieldList: [
          'name',
          'type',
          'displayName = properties.displayName',
          'environmentName',
          'environmentType',
          'isManagedEnvironment'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(environmentName)': 'asc',
          'tostring(type)': 'asc'
        }
      }
    ]
  },
  'model-driven-apps': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerapps/modeldrivenapps'"]
      },
      LAST_USED_JOIN_CLAUSE,
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))'
      },
      {
        $type: 'extend',
        FieldName: 'ownerDisplayName',
        Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))'
      },
      {
        $type: 'project',
        FieldList: [
          'displayName = properties.displayName',
          'location',
          'createdAt = properties.createdAt',
          'environmentId = properties.environmentId',
          'ownerName = ownerDisplayName',
          'lastUsed',
          'appModuleId = tostring(properties.appModuleId)',
          'logicalName = tostring(properties.logicalName)'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(createdAt)': 'desc'
        }
      }
    ]
  },
  'cloud-flows': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerautomate/cloudflows'"]
      },
      LAST_USED_JOIN_CLAUSE,
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))'
      },
      {
        $type: 'extend',
        FieldName: 'ownerDisplayName',
        Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))'
      },
      ...FLOW_TRIGGER_EXTEND_CLAUSES,
      {
        $type: 'project',
        FieldList: [
          'name',
          'location',
          'displayName = properties.displayName',
          'createdAt = properties.createdAt',
          'environmentId = properties.environmentId',
          'ownerGuid',
          'ownerName = ownerDisplayName',
          'state = flowStatus',
          ...FLOW_TRIGGER_PROJECTIONS,
          'lastUsed'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(createdAt)': 'desc'
        }
      }
    ]
  },
  // Full Copilot Studio agent inventory. Field selection mirrors the documented
  // microsoft.copilotstudio/agents schema (core, Entra identity, and configuration
  // properties) plus the environment / environment group context that the Power
  // Platform admin center joins in.
  // Schema: https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-agent-inventory
  // Join pattern: https://learn.microsoft.com/en-us/power-platform/admin/inventory-api
  'copilot-agents': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.copilotstudio/agents'"]
      },
      LAST_USED_JOIN_CLAUSE,
      // Resolve environment context (name, type, region, managed state, group id).
      {
        $type: 'extend',
        FieldName: 'joinKey',
        Expression: 'tolower(tostring(properties.environmentId))'
      },
      {
        $type: 'join',
        JoinKind: 'leftouter',
        RightTable: {
          TableName: 'PowerPlatformResources',
          Clauses: [
            {
              $type: 'where',
              FieldName: 'type',
              Operator: '==',
              Values: ["'microsoft.powerplatform/environments'"]
            },
            {
              $type: 'project',
              FieldList: [
                'joinKey = tolower(name)',
                'environmentName = properties.displayName',
                'environmentRegion = location',
                'environmentType = properties.environmentType',
                'isManagedEnvironment = properties.isManaged',
                'environmentGroupId = tolower(tostring(properties.environmentGroupId))'
              ]
            }
          ]
        },
        LeftColumnName: 'joinKey',
        RightColumnName: 'joinKey'
      },
      // Resolve the environment group display name from the group id above.
      {
        $type: 'join',
        JoinKind: 'leftouter',
        RightTable: {
          TableName: 'PowerPlatformResources',
          Clauses: [
            {
              $type: 'where',
              FieldName: 'type',
              Operator: '==',
              Values: ["'microsoft.powerplatform/environmentgroups'"]
            },
            {
              $type: 'project',
              FieldList: [
                'environmentGroupId = tolower(name)',
                'environmentGroupName = properties.displayName'
              ]
            }
          ]
        },
        LeftColumnName: 'environmentGroupId',
        RightColumnName: 'environmentGroupId'
      },
      {
        $type: 'extend',
        FieldName: 'distinctConnectors',
        Expression: 'tolong(properties["capabilitiesCounts"]["distinctPowerPlatformConnectors"])'
      },
      {
        $type: 'extend',
        FieldName: 'distinctConnectorOps',
        Expression: 'tolong(properties["capabilitiesCounts"]["distinctPowerPlatformConnectorsOperations"])'
      },
      {
        $type: 'project',
        FieldList: [
          'agentName = properties.displayName',
          // `agentId` (the row's top-level `name`) is the CDS bot ID. There is no separate
          // botId column: `properties.botId` is documented but never populated by Azure
          // Resource Graph, so projecting it only produced a permanently blank column.
          'agentId = name',
          'schemaName = tostring(properties.schemaName)',
          'harness = tostring(properties.harness)',
          // Agent generation marker exposed by Azure Resource Graph on
          // microsoft.copilotstudio/agents: true = Modern agent, false/null = Classic agent.
          // Projected raw (not via tobool) because the Resource Query engine coerces
          // tobool() results to 0/1 integers, while the raw property returns true/false/null.
          'isCLIAgent = properties.isCLIAgent',
          'createdIn = properties.createdIn',
          'environmentName',
          'environmentId = properties.environmentId',
          'environmentType',
          'environmentRegion',
          'environmentIsManaged = isManagedEnvironment',
          'environmentGroupName',
          'environmentGroupId',
          'location',
          'createdOn = properties.createdAt',
          'createdByGuid = tostring(properties.createdBy)',
          'ownerGuid = tostring(properties.ownerId)',
          'publishedOn = properties.lastPublishedAt',
          'lastUsed',
          'orchestration = tostring(properties.orchestration)',
          'model = tostring(properties.model)',
          'authentication = tostring(properties.authentication)',
          'channels = properties.channels',
          'sharedWithViewers = properties.sharedWithViewers',
          'sharedWithEditors = properties.sharedWithEditors',
          'isWebSearchEnabledForKnowledge = tobool(properties.isWebSearchEnabledForKnowledge)',
          'distinctConnectors',
          'distinctConnectorOps',
          'isManaged = tobool(properties.isManaged)',
          'isQuarantined = tobool(properties.isQuarantined)',
          'quarantinedAt = properties.quarantinedAt',
          'entraAgentId = tostring(properties.entraAgentId)',
          'entraAgentBlueprintId = tostring(properties.entraAgentBlueprintId)',
          'entraAppId = tostring(properties.entraAppId)'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(createdOn)': 'desc'
        }
      }
    ]
  },

  // ── Connector queries ────────────────────────────────────────────────────────

  // Canvas apps with vs without connectors
  // Intent: segment the estate into apps that use connectors and those that don't.
  // NOTE: the actual aggregation is computed in JS by buildConnectorCoverageReport()
  // below — array_length() over properties.connectors is not reliable through the
  // Resource Query clause engine, which was causing every app to report 0 connectors.
  // This entry only needs to exist so the reportId passes validation.
  'connector-coverage': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: []
  },

  // Per-connector app usage for canvas apps: which connectors are used, by how
  // many apps, and which apps those are.
  // NOTE: the actual aggregation is computed in JS by
  // buildConnectorAppUsageAggregation() below — array_length() over the
  // properties.connectors field is not reliable through the Resource Query
  // clause engine (the field arrives as a raw/serialized value, not a typed
  // array), which was causing every app to report a connectorCount of 0.
  // This entry only needs to exist so the reportId passes validation.
  'connector-count-distribution': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: []
  },

  // Canvas apps ranked by connector count (proxy for "top connectors").
  // Per-connector aggregation via mv-expand is not available in the PP
  // Resource Query clause format; this returns the apps with the most
  // connectors so admins can identify complexity hot-spots.
  'top-connectors-used': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 10
    },
    Clauses: []
  },
  'agent-connector-operations': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 5000
    },
    Clauses: []
  },
  'connector-options': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 5000
    },
    Clauses: []
  },
  'resources-using-connector': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 5000
    },
    Clauses: []
  },
  // Canvas apps ranked by connector count (proxy for "top connectors").
  // NOTE: computed in JS by buildTopConnectorsReport() below — same
  // array_length()-over-properties.connectors reliability issue as above.
  // This entry only needs to exist so the reportId passes validation.
  'top-connectors': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: []
  },

  // Canvas apps that have at least one connector, with their connector arrays.
  // Use to identify which apps use which connectors (impact analysis).
  // NOTE: computed in JS by buildCanvasAppsWithConnectorsReport() below — the
  // old `where connectorCount > 0` clause always evaluated false because
  // array_length(properties.connectors) returns 0/null through the clause
  // engine, so this report previously returned zero rows.
  'canvas-apps-with-connectors': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: []
  },

  // Canvas apps with connection type data projected.
  // "invoker" = each user's own credentials; "shared" = single credential for all users.
  // NOTE: computed in JS by buildConnectionTypeBreakdownReport() below.
  'connection-type-breakdown': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: []
  },

  // Canvas apps that contain at least one shared connection.
  // Shared connections use a single credential for all app users — important for security audits.
  // NOTE: computed in JS by buildSharedConnectionAppsReport() below — replaces the
  // fragile string-contains-on-serialized-JSON filter with an explicit field check.
  'shared-connection-apps': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: []
  },

  // ── New inventory schema resource types ─────────────────────────────────────

  // Code apps (microsoft.powerapps/codeapps) — BYOC and Vibe apps
  'code-apps': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerapps/codeapps'"]
      },
      LAST_USED_JOIN_CLAUSE,
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))'
      },
      {
        $type: 'extend',
        FieldName: 'ownerDisplayName',
        Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))'
      },
      {
        $type: 'project',
        FieldList: [
          'appId = name',
          'tenantId',
          'displayName = properties.displayName',
          'location',
          'createdAt = properties.createdAt',
          'lastModifiedAt = properties.lastModifiedAt',
          'environmentId = properties.environmentId',
          'subType = properties.subType',
          'isQuarantined = properties.isQuarantined',
          'ownerGuid',
          'ownerName = ownerDisplayName',
          'lastUsed'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(createdAt)': 'desc'
        }
      }
    ]
  },

  // App Builder apps (microsoft.powerapps/apps)
  // The same resource type also holds managed apps (properties.subType `microsoftApp`); the report
  // keeps subType visible and the client labels each row's app type.
  'app-builder-apps': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerapps/apps'"]
      },
      LAST_USED_JOIN_CLAUSE,
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))'
      },
      {
        $type: 'extend',
        FieldName: 'ownerDisplayName',
        Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))'
      },
      {
        $type: 'project',
        FieldList: [
          'appId = name',
          'tenantId',
          'displayName = properties.displayName',
          'location',
          'createdAt = properties.createdAt',
          'lastModifiedAt = properties.lastModifiedAt',
          'environmentId = properties.environmentId',
          'subType = properties.subType',
          'isQuarantined = properties.isQuarantined',
          'ownerGuid',
          'ownerName = ownerDisplayName',
          'lastUsed'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(createdAt)': 'desc'
        }
      }
    ]
  },

  // Every Power Apps type in one list: canvas, model-driven, code, managed, App Builder, and any
  // type Microsoft adds under microsoft.powerapps/. Rows carry the raw type and subType; the client
  // labels them so unknown types stay visible under their reported name.
  'power-apps': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: 'startswith',
        Values: ["'microsoft.powerapps/'"]
      },
      LAST_USED_JOIN_CLAUSE,
      {
        $type: 'extend',
        FieldName: 'ownerGuid',
        Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))'
      },
      {
        $type: 'extend',
        FieldName: 'ownerDisplayName',
        Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))'
      },
      {
        $type: 'project',
        FieldList: [
          'appId = name',
          'tenantId',
          'displayName = properties.displayName',
          'resourceType = type',
          'subType = properties.subType',
          'location',
          'createdAt = properties.createdAt',
          'lastModifiedAt = properties.lastModifiedAt',
          'environmentId = properties.environmentId',
          'isQuarantined = properties.isQuarantined',
          'ownerGuid',
          'ownerName = ownerDisplayName',
          'lastUsed'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(createdAt)': 'desc'
        }
      }
    ]
  },

  // Agent flows (microsoft.powerautomate/agentflows) — AI-orchestrated flows
  'agent-flows': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerautomate/agentflows'"]
      },
      LAST_USED_JOIN_CLAUSE,
      {
        $type: 'extend',
        FieldName: 'joinKey',
        Expression: 'tolower(tostring(properties.environmentId))'
      },
      {
        $type: 'join',
        JoinKind: 'leftouter',
        RightTable: {
          TableName: 'PowerPlatformResources',
          Clauses: [
            {
              $type: 'where',
              FieldName: 'type',
              Operator: '==',
              Values: ["'microsoft.powerplatform/environments'"]
            },
            {
              $type: 'project',
              FieldList: [
                'joinKey = tolower(name)',
                'environmentName = properties.displayName'
              ]
            }
          ]
        },
        LeftColumnName: 'joinKey',
        RightColumnName: 'joinKey'
      },
      {
        $type: 'extend',
        FieldName: 'ownerDisplayName',
        Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))'
      },
      ...FLOW_TRIGGER_EXTEND_CLAUSES,
      {
        $type: 'project',
        FieldList: [
          'displayName = properties.displayName',
          'status = properties.status',
          'location',
          'createdAt = properties.createdAt',
          'lastModifiedAt = properties.lastModifiedAt',
          'environmentName',
          'workflowEntityId = properties.workflowEntityId',
          'ownerName = ownerDisplayName',
          ...FLOW_TRIGGER_PROJECTIONS,
          'lastUsed'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(createdAt)': 'desc'
        }
      }
    ]
  },

  // Environment groups (microsoft.powerplatform/environmentgroups)
  'environment-groups-report': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerplatform/environmentgroups'"]
      },
      {
        $type: 'project',
        FieldList: [
          'groupId = name',
          'displayName = properties.displayName',
          'description = properties.description',
          'location',
          'lastModifiedAt = properties.lastModifiedAt',
          'createdAt = properties.createdAt'
        ]
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tostring(displayName)': 'asc'
        }
      }
    ]
  },

  // Count of canvas apps that use connectors, grouped by environment.
  // Intent: understand connector adoption patterns per environment for DLP decisions.
  'connector-usage-by-environment': {
    TableName: 'PowerPlatformResources',
    Options: {
      Top: 100
    },
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: '==',
        Values: ["'microsoft.powerapps/canvasapps'"]
      },
      {
        $type: 'extend',
        FieldName: 'connectorCount',
        Expression: 'coalesce(array_length(properties.connectors), 0)'
      },
      {
        $type: 'where',
        FieldName: 'connectorCount',
        Operator: '>',
        Values: ['0']
      },
      {
        $type: 'extend',
        FieldName: 'envId',
        Expression: 'tostring(properties.environmentId)'
      },
      {
        $type: 'summarize',
        SummarizeClauseExpression: {
          OperatorName: 'count',
          OperatorFieldName: 'AppCount',
          FieldList: ['envId']
        }
      },
      {
        $type: 'orderby',
        FieldNamesAscDesc: {
          'tolong(AppCount)': 'desc'
        }
      }
    ]
  }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ reportId: string }> }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { reportId } = await params
    const { searchParams } = new URL(request.url)
    if (reportId === 'm365-agent-flows') {
      const parsed = z.object({
        tenant: z.uuid().optional(),
        skipToken: z.string().min(1).max(32768).optional(),
      }).strict().safeParse(Object.fromEntries(searchParams))
      if (!parsed.success || [...searchParams.keys()].some(key => searchParams.getAll(key).length !== 1)) {
        return Response.json({ error: 'Invalid workflow agent flow report filters.' }, { status: 400 })
      }
      const result = await getM365AgentFlowsPage({ ...parsed.data, signal: request.signal })
      if (result.data.length) {
        try {
          const { accessToken } = await getServerTokens()
          if (accessToken) result.data = await enrichOwnerData(result.data, accessToken)
        } catch {
          logger.warn('[Inventory Report] Workflow agent flow owner names could not be resolved; retaining reported owner IDs')
        }
      }
      return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    const consolidated = CONSOLIDATED_INVENTORY_REPORTS.find(report => report.id === reportId)
    if (consolidated) {
      const parsed = z.object({ tenant: z.uuid().optional() }).strict().safeParse(Object.fromEntries(searchParams))
      if (!parsed.success || [...searchParams.keys()].some(key => searchParams.getAll(key).length !== 1)) {
        return Response.json({ error: 'Invalid inventory scope. Report filters apply to the reconciled snapshot in the report UI.' }, { status: 400 })
      }
      return Response.json(await getConsolidatedInventorySnapshot(consolidated.id, {
        tenant: parsed.data.tenant, signal: request.signal,
      }), { headers: { 'Cache-Control': 'private, no-store' } })
    }
    const preset = getInventoryReportPreset(reportId)
    if (preset) {
      const parsed = presetRequestSchema.safeParse(Object.fromEntries(searchParams))
      if (!parsed.success || [...searchParams.keys()].some(key => searchParams.getAll(key).length !== 1)) {
        return Response.json({ error: 'Invalid inventory report filters.' }, { status: 400 })
      }
      const filters = parsed.data
      if (hasUnsupportedInventoryFilters(preset, searchParams.keys())) {
        return Response.json({ error: 'The selected report does not support those filters.' }, { status: 400 })
      }
      if (isMissingRequiredInventoryAsset(preset, filters)) {
        return Response.json({ error: 'The selected report requires an asset ID or name.' }, { status: 400 })
      }
      return Response.json(await getInventoryPresetPage(preset, filters, {
        tenant: filters.tenant, skipToken: filters.skipToken, signal: request.signal,
      }), { headers: { 'Cache-Control': 'private, no-store' } })
    }
    const skipToken = searchParams.get('skipToken')
    const connectorId = searchParams.get('connectorId')?.trim() || ''
    const agentId = searchParams.get('agentId')?.trim() || ''

    // Desktop flows are not available via Resource Query; build from Dataverse per environment.
    if (reportId === 'desktop-flows') {
      const { accessToken, idToken, refreshToken } = await getServerTokens()
      const result = await buildDesktopFlowsReport({ userTokens: { accessToken, idToken, refreshToken } })
      return Response.json(result)
    }

    // Last Used reports are built dynamically (configurable days threshold).
    const isLastUsedReport = LAST_USED_REPORT_IDS.has(reportId)
    const isJsAggregatedReport = JS_AGGREGATED_REPORT_IDS.has(reportId)
    const isParameterizedReport = PARAMETERIZED_REPORT_IDS.has(reportId)

    // Validate report ID
    if (!isLastUsedReport && !isJsAggregatedReport && !isParameterizedReport && !reportQueries[reportId]) {
      return Response.json({ error: `Unknown report: ${reportId}` }, { status: 400 })
    }

    // The agent id is interpolated into a KQL string literal, so it must be a
    // GUID and nothing else.
    if (reportId === 'agent-lookup' && !GUID_RE.test(agentId)) {
      return Response.json(
        { error: 'A valid agent ID (GUID) is required for this report.' },
        { status: 400 }
      )
    }

    // SECURITY: log only that a continuation token was supplied, never its value.
    logger.debug(`[Inventory Report] Fetching report: ${reportId}${skipToken ? ' (paged)' : ''}`)

    // Get tokens from server-side store
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    
    if (!accessToken && !idToken && !refreshToken) {
      console.error('[Inventory Report] No tokens available in store')
      return Response.json({ 
        error: 'Authentication required',
        message: 'Please sign out and sign back in to refresh your session.'
      }, { status: 401 })
    }

    // Get delegated Power Platform token
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken: refreshToken
    })
    if (!ppToken) {
      console.error('[Inventory Report] Failed to get Power Platform token')
      return Response.json({ error: 'Failed to obtain Power Platform token' }, { status: 500 })
    }

    if (reportId === 'connector-usage-by-environment') {
      const result = await buildConnectorUsageByEnvironmentReport(ppToken)
      return Response.json(result)
    }

    if (reportId === 'top-connectors-used') {
      const result = await buildTopConnectorsUsedReport(ppToken)
      return Response.json(result)
    }

    if (reportId === 'connector-count-distribution') {
      const result = await buildConnectorCountDistributionReport(ppToken)
      return Response.json(result)
    }

    if (reportId === 'connector-count-per-resource') {
      return Response.json(await buildConnectorCountPerResourceReport(ppToken))
    }

    if (reportId === 'connector-coverage') {
      const result = await buildConnectorCoverageReport(ppToken)
      return Response.json(result)
    }

    if (reportId === 'top-connectors') {
      const result = await buildTopConnectorsReport(ppToken, accessToken)
      return Response.json(result)
    }

    if (reportId === 'canvas-apps-with-connectors') {
      const result = await buildCanvasAppsWithConnectorsReport(ppToken, accessToken)
      return Response.json(result)
    }

    if (reportId === 'connection-type-breakdown') {
      const result = await buildConnectionTypeBreakdownReport(ppToken)
      return Response.json(result)
    }

    if (reportId === 'shared-connection-apps') {
      const result = await buildSharedConnectionAppsReport(ppToken, accessToken)
      return Response.json(result)
    }

    if (reportId === 'agent-connector-operations') {
      const result = await buildAgentConnectorOperationsReport(ppToken)
      return Response.json(result)
    }

    if (reportId === 'connector-options') {
      const result = await buildConnectorOptionsReport(ppToken)
      return Response.json(result)
    }

    if (reportId === 'total-resource-count') {
      return Response.json(await buildTotalResourceCountReport(ppToken))
    }

    if (reportId === 'resource-count-by-environment') {
      return Response.json(await buildResourceCountByEnvironmentReport(ppToken))
    }

    if (reportId === 'agents-by-harness') {
      return Response.json(await buildAgentsByHarnessReport(ppToken))
    }

    if (reportId === 'environments-without-group') {
      return Response.json(await buildEnvironmentsWithoutGroupReport(ppToken))
    }

    if (reportId === 'connector-catalog' || reportId === 'deprecated-connectors') {
      const result = await buildConnectorCatalogReport(ppToken, {
        deprecatedOnly: reportId === 'deprecated-connectors',
      })
      return Response.json(result)
    }

    if (reportId === 'flow-triggers') {
      return Response.json(await buildFlowTriggersReport(ppToken))
    }

    if (reportId === 'http-request-trigger-flows') {
      return Response.json(await buildHttpRequestTriggerFlowsReport(ppToken))
    }

    if (reportId === 'quarantined-resources') {
      return Response.json(await buildQuarantinedResourcesReport(ppToken, accessToken))
    }

    if (reportId === 'resources-using-connector') {
      const result = await buildResourcesUsingConnectorReport(ppToken, connectorId)
      if (result.error) {
        return Response.json(result, { status: 400 })
      }
      return Response.json(result)
    }

    // Build request with pagination support
    let query: InventoryQuery
    if (isLastUsedReport) {
      const daysParam = parseInt(searchParams.get('days') || '7', 10)
      const days = Number.isFinite(daysParam) && daysParam > 0 && daysParam <= 365 ? daysParam : 7
      const lastUsedQuery = buildLastUsedQuery(reportId, days)
      if (!lastUsedQuery) {
        return Response.json({ error: `Unknown last-used report: ${reportId}` }, { status: 400 })
      }
      query = lastUsedQuery
    } else if (reportId === 'agent-lookup') {
      query = buildAgentLookupQuery(agentId)
    } else if (reportId === 'recent-resources') {
      const daysParam = parseInt(searchParams.get('days') || '30', 10)
      const days = Number.isFinite(daysParam) && daysParam > 0 && daysParam <= 365 ? daysParam : 30
      query = buildRecentResourcesQuery(days)
    } else {
      query = { ...reportQueries[reportId] }
    }
    
    // Add skipToken parameter for pagination if provided
    // Per: https://learn.microsoft.com/en-us/rest/api/power-platform/resourcequery/resources/query-resources
    if (skipToken) {
      query.Options = {
        ...query.Options,
        SkipToken: skipToken
      }
      // Remove Skip when using SkipToken
      delete query.Options.Skip
    }
    
    const url = INVENTORY_QUERY_URL

    logger.debug('[Inventory Report] Query:', JSON.stringify(query, null, 2))

    let response
    try {
      response = await fetchWithRetry(
        url,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${ppToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(query)
        },
        { timeoutMs: 20000, maxRetries: 2 }
      )
    } catch (fetchError) {
      if (isTimeoutLikeError(fetchError)) {
        console.error('[Inventory Report] Resource query timed out after retries', {
          reportId,
          hasSkipToken: !!skipToken,
        })
        // Return a graceful payload so the caller can keep already-fetched pages.
        return Response.json({
          data: [],
          count: 0,
          skipToken: null,
          hasMore: false,
          truncated: true,
          warning: 'Resource query timed out and was truncated. Retry to continue pagination.',
        })
      }
      throw fetchError
    }

    if (!response.ok) {
      const errorText = await response.text()

      // Detect "user is not a Power Platform admin" — the inventory API returns
      // 403 AccessDenied for any signed-in user who lacks Power Platform
      // Administrator (or Global Admin / Dynamics 365 Administrator) in the
      // tenant. Delegated API permissions on the app registration do NOT grant
      // this; the API checks the user's Entra role at request time.
      // Ref: https://learn.microsoft.com/en-us/power-platform/admin/programmability-authentication-v2
      if (response.status === 403) {
        let parsedCode = ''
        try {
          const parsed = JSON.parse(errorText)
          parsedCode = parsed?.error?.code || parsed?.code || ''
        } catch { /* not JSON, ignore */ }

        if (parsedCode === 'AccessDenied' || /access\s*is\s*denied/i.test(errorText)) {
          console.warn('[Inventory Report] AccessDenied — signed-in user lacks Power Platform admin role', { reportId })
          return Response.json(
            {
              error: 'Power Platform Administrator role required',
              message: 'This report calls a tenant admin API. Your account needs the Power Platform Administrator, Dynamics 365 Administrator, or Global Administrator directory role. Request the role (via PIM if applicable), sign out of the portal, and sign back in.',
              code: 'AccessDenied',
              accessDenied: true,
              adminRoleRequired: true,
            },
            { status: 403 }
          )
        }
      }

      logUpstreamFailure('Inventory Report', response, errorText)
      // A provider 401 is not an expired portal session; the browser would sign the user out on it.
      const clientStatus = response.status === 401 ? 403 : response.status
      return Response.json(
        { error: 'Failed to fetch report data', status: clientStatus },
        { status: clientStatus }
      )
    }

    const data = await response.json() as InventoryListResponse
    logger.debug('[Inventory Report] Success, returned', data.count || data.data?.length || 0, 'results')

    if (reportId === 'agent-flows' && data.data && Array.isArray(data.data)) {
      data.data = data.data.map((row) => ({
        ...row,
        status: typeof row.status === 'string' && row.status.trim() ? row.status : 'Not reported',
        lastModifiedAt: formatFriendlyDateTime(row.lastModifiedAt),
      }))
    }

    if ((reportId === 'copilot-agents' || reportId === 'agent-lookup') && data.data && Array.isArray(data.data)) {
      data.data = data.data.map(mapCopilotAgentRow)
      try {
        if (accessToken) data.data = await enrichAgentPrincipals(data.data, accessToken)
      } catch (enrichError) {
        console.error('[Inventory Report] Failed to enrich agent principals:', enrichError)
        // Continue with raw GUIDs
      }
    }

    // Top creators groups by properties.createdBy, so resolve that GUID rather
    // than the owner GUID the other reports carry.
    if (reportId === 'top-creators' && data.data && Array.isArray(data.data)) {
      try {
        if (accessToken) data.data = await enrichCreatorNames(data.data, accessToken)
      } catch (enrichError) {
        console.error('[Inventory Report] Failed to enrich creator names:', enrichError)
      }
    }

    // Enrich owner data with display names from Entra ID for reports that have ownerGuid
    const reportsWithOwners = ['resources-by-owner', 'cloud-flows', 'canvas-apps', 'model-driven-apps', 'recent-resources', 'top-connectors', 'canvas-apps-with-connectors', 'shared-connection-apps', 'code-apps', 'app-builder-apps', 'power-apps', 'last-used-stale']
    if (reportsWithOwners.includes(reportId) && data.data && Array.isArray(data.data)) {
      try {
        if (accessToken) {
          const enrichedData = await enrichOwnerData(data.data, accessToken)
          data.data = enrichedData
        }
      } catch (enrichError) {
        console.error('[Inventory Report] Failed to enrich owner data:', enrichError)
        // Continue with non-enriched data
      }
    }

    // Add pagination metadata
    // The API returns skipToken for next page navigation
    const result = {
      ...data,
      skipToken: data.skipToken || null,
      pageSize: query.Options?.Top || 100,
      hasMore: !!(data.skipToken)
    }

    return Response.json(result)

  } catch (error) {
    if (error instanceof M365FlowReportError) {
      logger.warn('[Inventory Report] Workflow agent flow request failed', { code: error.code, status: error.status, upstreamStatus: error.upstreamStatus })
      return Response.json({
        error: error.message, message: error.clientDetail, code: error.code, upstreamStatus: error.upstreamStatus,
        ...(['inventory_mfa_required', 'inventory_delegated_exchange_failed'].includes(error.code) ? { interactionRequired: true } : {}),
        ...(error.code === 'inventory_consent_required' ? { consentRequired: true } : {}),
      }, { status: error.status, headers: { 'Cache-Control': 'private, no-store' } })
    }
    return toClientError(error, {
      fallback: error instanceof UnsupportedInventoryTenantError
        ? 'Select the signed-in account tenant to run this report. Secondary-tenant delegated inventory reporting is not supported.'
        : 'Unable to load the inventory report.',
      logPrefix: 'Inventory Report',
    })
  }
}
