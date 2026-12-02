import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { getBapTokenForUser } from '@/lib/graphClient'
import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { INVENTORY_QUERY_URL, LAST_USED_JOIN_CLAUSE } from '@/lib/power-platform-inventory-api'
import { isValidDataverseUrl } from '@/lib/validators'
import { fetchWithRetry } from '@/lib/graphFetch'
import { toClientError } from '@/lib/api-errors'
import { readCachedValue, scopeCacheKey, writeCachedValue } from '@/lib/cache'
import { fetchODataJson, walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import { mapWithConcurrency } from '@/lib/dataverse/auditExport'
import { logger } from '@/lib/logger'
import { resolveAgentHarness } from '@/lib/copilot-studio/agentHarness'
import type { CopilotStudioAgentsIssue, CopilotStudioAgentsMeta } from '@/types/agentAnalytics'
import { OWNER_ANNOTATIONS, parseBotOwner, type AgentOwnerType } from '@/lib/copilot-studio/agentOwner'
import { authorizeInventoryTenant, UnsupportedInventoryTenantError } from '@/lib/power-platform/inventoryAccess.server'
import { inventoryLiteral, inventoryWhere } from '@/lib/power-platform/inventoryQuery'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// Cached per caller and tenant, and only when every source answered. Revoking a
// role or consent can therefore show a stale list for up to this long; the
// Reload action passes `refresh=1` to bypass it.
const AGENT_CACHE_TTL_SECONDS = 10 * 60
const AGENT_INVENTORY_PAGE_SIZE = 1000
const AGENT_INVENTORY_MAX_PAGES = 10
const AGENT_DATAVERSE_MAX_PAGES = 20
// 5000 rows per page, so this reads up to 60 000 transcripts per environment.
const AGENT_TRANSCRIPT_MAX_PAGES = 12
const ENRICHMENT_CONCURRENCY = 4
const SPARKLINE_DAYS = 7

interface BapEnv {
  name: string
  properties?: {
    displayName?: string
    linkedEnvironmentMetadata?: { instanceUrl?: string }
  }
}

interface InventoryCounts {
  distinctPowerPlatformConnectors?: number
  distinctPowerPlatformConnectorsOperations?: number
}

interface InventorySharing {
  userCount?: number
  groupCount?: number
  entireTenant?: boolean
}

interface InventoryAgentRow {
  agentId: string
  agentName: string | null
  environmentId: string
  createdAt: string | null
  lastPublishedAt: string | null
  createdIn: string | null
  schemaName: string | null
  harness: string | null
  isManaged: unknown
  isCLIAgent: unknown
  isQuarantined: unknown
  quarantinedAt: string | null
  entraAppId: string | null
  entraAgentId: string | null
  entraAgentBlueprintId: string | null
  orchestration: string | null
  model: string | null
  authentication: string | null
  channels: unknown
  sharedWithViewers: unknown
  sharedWithEditors: unknown
  isWebSearchEnabledForKnowledge: unknown
  ownerId: string | null
  createdBy: string | null
  capabilitiesCounts: InventoryCounts
  lastUsed: string | null
}

interface DataverseBotRow {
  [key: string]: unknown
  botid?: string
  name?: string
  statecode?: number
  statuscode?: number
  publishedon?: string | null
  createdon?: string
  modifiedon?: string
  runtimeprovider?: number | null
  schemaname?: string | null
  authenticationmode?: number | null
  authenticationtrigger?: number | null
  accesscontrolpolicy?: number | null
  authorizedsecuritygroupids?: string | null
  language?: number | null
  ismanaged?: boolean | null
  solutionid?: string | null
  origin?: string | null
  componentstate?: number | null
  supportedlanguages?: string | null
  _ownerid_value?: string | null
  _createdby_value?: string | null
  _modifiedby_value?: string | null
  _publishedby_value?: string | null
  ['_ownerid_value@Microsoft.Dynamics.CRM.lookuplogicalname']?: string | null
  iconbase64?: string | null
  ['_ownerid_value@OData.Community.Display.V1.FormattedValue']?: string | null
  ['_createdby_value@OData.Community.Display.V1.FormattedValue']?: string | null
  ['_modifiedby_value@OData.Community.Display.V1.FormattedValue']?: string | null
  ['_publishedby_value@OData.Community.Display.V1.FormattedValue']?: string | null
}

interface DataverseAgentEnrichment {
  botid: string
  name: string
  statecode: number | null
  statuscode: number | null
  publishedon: string | null
  createdon: string
  modifiedon: string
  runtimeprovider: number | null
  schemaname: string | null
  authenticationmode: number | null
  authenticationtrigger: number | null
  accesscontrolpolicy: number | null
  authorizedsecuritygroupids: string | null
  language: number | null
  ismanaged: boolean | null
  solutionid: string | null
  origin: string | null
  componentstate: number | null
  supportedlanguages: string | null
  ownerId: string | null
  ownerDisplayName: string | null
  ownerType: AgentOwnerType | null
  createdById: string | null
  createdByDisplayName: string | null
  modifiedById: string | null
  modifiedByDisplayName: string | null
  publishedById: string | null
  publishedByDisplayName: string | null
  iconbase64: string | null
  transcriptCount30d: number | null
  transcriptCountTruncated: boolean
  transcriptsByDay: number[] | null
}

/**
 * `forbidden` is a 403 (no read privilege on the Conversation Transcript table), `reauth_required` a 401,
 * `not_applicable` a 404 (the table is not installed, so there is nothing to count and nothing to report).
 */
type TranscriptStatus = 'ok' | 'truncated' | 'unavailable' | 'forbidden' | 'reauth_required' | 'not_applicable'

interface EnvironmentEnrichment {
  agents: Map<string, DataverseAgentEnrichment>
  /**
   * `forbidden` is a Dataverse 401/403 (no security role); `consent_required` means the portal has no
   * delegated Dataverse consent in the signed-in tenant; `reauth_required` is a missing or expired
   * session; `unavailable` is any other failure.
   */
  status: 'ok' | 'forbidden' | 'consent_required' | 'reauth_required' | 'unavailable'
  transcripts: TranscriptStatus
}

interface EnvironmentMeta {
  environmentId: string
  displayName: string
  instanceUrl: string
}

function normalizeInstanceUrl(value: string): string {
  return value.trim().replace(/\/+$/, '').toLowerCase()
}

function toOptionalBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1') return true
    if (normalized === 'false' || normalized === '0') return false
  }
  return null
}

function toOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function toOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function toStringArray(value: unknown): string[] | null {
  if (Array.isArray(value)) {
    const parsed = value
      .map((item) => toOptionalString(item))
      .filter((item): item is string => item != null)
    return parsed.length > 0 ? parsed : null
  }

  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed.startsWith('[')) return trimmed.length > 0 ? [trimmed] : null
    try {
      const parsed = JSON.parse(trimmed)
      if (!Array.isArray(parsed)) return null
      const values = parsed
        .map((item) => toOptionalString(item))
        .filter((item): item is string => item != null)
      return values.length > 0 ? values : null
    } catch {
      return null
    }
  }

  return null
}

function toSharing(value: unknown): InventorySharing | null {
  if (!value) return null
  let candidate: unknown = value
  if (typeof value === 'string') {
    try {
      candidate = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (typeof candidate !== 'object' || candidate == null) return null
  const sharing = candidate as Record<string, unknown>
  return {
    userCount: toOptionalNumber(sharing.userCount) ?? undefined,
    groupCount: toOptionalNumber(sharing.groupCount) ?? undefined,
    entireTenant: toOptionalBool(sharing.entireTenant) ?? undefined,
  }
}

function asInventoryRow(raw: Record<string, unknown>): InventoryAgentRow | null {
  const agentId = toOptionalString(raw.agentId ?? raw.name)
  const environmentId = toOptionalString(raw.environmentId)
  if (!agentId || !environmentId) return null

  const capabilitiesCountsRaw = raw.capabilitiesCounts
  const capabilitiesCountsObj =
    typeof capabilitiesCountsRaw === 'object' && capabilitiesCountsRaw != null
      ? (capabilitiesCountsRaw as Record<string, unknown>)
      : null

  return {
    agentId,
    agentName: toOptionalString(raw.agentName),
    environmentId,
    createdAt: toOptionalString(raw.createdAt),
    lastPublishedAt: toOptionalString(raw.lastPublishedAt),
    createdIn: toOptionalString(raw.createdIn),
    schemaName: toOptionalString(raw.schemaName),
    harness: toOptionalString(raw.harness),
    isManaged: raw.isManaged ?? null,
    isCLIAgent: raw.isCLIAgent ?? null,
    isQuarantined: raw.isQuarantined ?? null,
    quarantinedAt: toOptionalString(raw.quarantinedAt),
    entraAppId: toOptionalString(raw.entraAppId),
    entraAgentId: toOptionalString(raw.entraAgentId),
    entraAgentBlueprintId: toOptionalString(raw.entraAgentBlueprintId),
    orchestration: toOptionalString(raw.orchestration),
    model: toOptionalString(raw.model),
    authentication: toOptionalString(raw.authentication),
    channels: raw.channels ?? null,
    sharedWithViewers: raw.sharedWithViewers ?? null,
    sharedWithEditors: raw.sharedWithEditors ?? null,
    isWebSearchEnabledForKnowledge: raw.isWebSearchEnabledForKnowledge ?? null,
    ownerId: toOptionalString(raw.ownerId),
    createdBy: toOptionalString(raw.createdBy),
    capabilitiesCounts: {
      distinctPowerPlatformConnectors:
        toOptionalNumber(raw.distinctConnectors) ??
        toOptionalNumber(capabilitiesCountsObj?.distinctPowerPlatformConnectors) ??
        undefined,
      distinctPowerPlatformConnectorsOperations:
        toOptionalNumber(raw.distinctConnectorOps) ??
        toOptionalNumber(capabilitiesCountsObj?.distinctPowerPlatformConnectorsOperations) ??
        undefined,
    },
    lastUsed: toOptionalString(raw.lastUsed),
  }
}

interface EnvironmentsResult {
  environments: EnvironmentMeta[]
  /** `unavailable` means the list could not be read, which is not the same as no environments. */
  status: 'ok' | 'unavailable'
}

async function getEnvironments(): Promise<EnvironmentsResult> {
  let token: string
  try {
    token = await getBapTokenForUser()
  } catch (error) {
    // A missing session or consent must reach the client as reauth_required
    // rather than an empty environment list.
    if (isDelegatedAuthRequiredError(error)) throw error
    logger.warn('[copilot-studio/agents] BAP token unavailable')
    return { environments: [], status: 'unavailable' }
  }

  try {
    const response = await fetch(
      'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2021-04-01&$expand=properties.linkedEnvironmentMetadata',
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) }
    )
    if (!response.ok) {
      logger.warn(`[copilot-studio/agents] getEnvironments HTTP ${response.status}`)
      return { environments: [], status: 'unavailable' }
    }

    const payload = (await response.json()) as { value?: BapEnv[] }
    const environments = (payload.value ?? [])
      .map((env) => {
        const environmentId = toOptionalString(env.name)
        const displayName = toOptionalString(env.properties?.displayName)
        const instanceUrl = toOptionalString(env.properties?.linkedEnvironmentMetadata?.instanceUrl)
        if (!environmentId || !instanceUrl) return null
        return {
          environmentId,
          displayName: displayName ?? environmentId,
          instanceUrl: instanceUrl.replace(/\/+$/, ''),
        }
      })
      .filter((env): env is EnvironmentMeta => env != null)
    return { environments, status: 'ok' }
  } catch {
    logger.warn('[copilot-studio/agents] getEnvironments request failed')
    return { environments: [], status: 'unavailable' }
  }
}

async function getInventoryToken(): Promise<string | null> {
  try {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken && !idToken && !refreshToken) return null
    return await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })
  } catch (error) {
    // A missing session or consent must reach the client as reauth_required
    // rather than an empty agent list.
    if (isDelegatedAuthRequiredError(error)) throw error
    logger.warn('[copilot-studio/agents] Inventory delegated token unavailable')
    return null
  }
}

interface InventoryFetchResult {
  rows: InventoryAgentRow[]
  /** `ok` is complete; `partial` stopped on an error after some pages; `truncated` hit the page cap. */
  status: 'ok' | 'partial' | 'truncated' | 'forbidden' | 'unavailable'
}

async function fetchInventoryAgents(tenantId: string): Promise<InventoryFetchResult> {
  const token = await getInventoryToken()
  if (!token) return { rows: [], status: 'unavailable' }

  const allRows: InventoryAgentRow[] = []
  let skipToken: string | null = null
  let pageCount = 0

  do {
    const query = {
      TableName: 'PowerPlatformResources',
      Options: {
        Top: AGENT_INVENTORY_PAGE_SIZE,
        ...(skipToken ? { SkipToken: skipToken } : {}),
      },
      Clauses: [
        inventoryWhere('tenantId', '=~', [inventoryLiteral(tenantId)]),
        { $type: 'where', FieldName: 'type', Operator: '==', Values: ["'microsoft.copilotstudio/agents'"] },
        {
          ...LAST_USED_JOIN_CLAUSE,
          RightTable: {
            ...LAST_USED_JOIN_CLAUSE.RightTable,
            Clauses: [
              inventoryWhere('tenantId', '=~', [inventoryLiteral(tenantId)]),
              ...LAST_USED_JOIN_CLAUSE.RightTable.Clauses,
            ],
          },
        },
        {
          $type: 'project',
          FieldList: [
            'tenantId',
            'agentId = name',
            'agentName = properties.displayName',
            'environmentId = tostring(properties.environmentId)',
            'createdAt = properties.createdAt',
            'lastPublishedAt = properties.lastPublishedAt',
            'createdIn = tostring(properties.createdIn)',
            'schemaName = tostring(properties.schemaName)',
            'harness = tostring(properties.harness)',
            'isManaged = properties.isManaged',
            'isCLIAgent = properties.isCLIAgent',
            'isQuarantined = properties.isQuarantined',
            'quarantinedAt = properties.quarantinedAt',
            'entraAppId = tostring(properties.entraAppId)',
            'entraAgentId = tostring(properties.entraAgentId)',
            'entraAgentBlueprintId = tostring(properties.entraAgentBlueprintId)',
            'orchestration = tostring(properties.orchestration)',
            'model = tostring(properties.model)',
            'authentication = tostring(properties.authentication)',
            'channels = properties.channels',
            'sharedWithViewers = properties.sharedWithViewers',
            'sharedWithEditors = properties.sharedWithEditors',
            'isWebSearchEnabledForKnowledge = properties.isWebSearchEnabledForKnowledge',
            'ownerId = tostring(properties.ownerId)',
            'createdBy = tostring(properties.createdBy)',
            'capabilitiesCounts = properties.capabilitiesCounts',
            'distinctConnectors = tolong(properties["capabilitiesCounts"]["distinctPowerPlatformConnectors"])',
            'distinctConnectorOps = tolong(properties["capabilitiesCounts"]["distinctPowerPlatformConnectorsOperations"])',
            'lastUsed',
          ],
        },
      ],
    }

    let payload: {
      data?: Array<Record<string, unknown>>
      value?: Array<Record<string, unknown>>
      skipToken?: string | null
    }
    try {
      const response = await fetchWithRetry(
        INVENTORY_QUERY_URL,
        {
          method: 'POST',
          cache: 'no-store',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(query),
        },
        {
          label: 'copilot-studio/inventory-agents',
          maxAttempts: 2,
          timeoutMs: 20_000,
          retryOnTimeout: true,
          maxResponseBytes: 10 * 1024 * 1024,
        }
      )

      if (!response.ok) {
        if (response.status === 400 || response.status === 401) {
          const diagnostic = await response.text()
          if (/\bAADSTS65001\b/.test(diagnostic)) {
            throw new DelegatedAuthRequiredError('consent_required', 'Inventory delegated consent required', ['https://api.powerplatform.com/.default'])
          }
          if (/\bAADSTS(?:50076|50079)\b/.test(diagnostic)) {
            throw new DelegatedAuthRequiredError('obo_failed', 'AADSTS50076')
          }
          if (/\bS2S33107\b|failed to (?:acquire|get) OBO token/i.test(diagnostic)) {
            throw new DelegatedAuthRequiredError('obo_failed', 'Inventory delegated token exchange failed')
          }
        }
        logger.warn(`[copilot-studio/agents] Inventory query HTTP ${response.status}`)
        return {
          rows: allRows,
          status: pageCount > 0 ? 'partial' : response.status === 403 ? 'forbidden' : 'unavailable',
        }
      }
      payload = (await response.json()) as typeof payload
    } catch (error) {
      if (isDelegatedAuthRequiredError(error)) throw error
      logger.warn('[copilot-studio/agents] Inventory query request failed')
      return { rows: allRows, status: pageCount === 0 ? 'unavailable' : 'partial' }
    }

    const pageRows = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.value)
        ? payload.value
        : []

    for (const raw of pageRows) {
      if (typeof raw.tenantId !== 'string' || raw.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
        logger.warn('[copilot-studio/agents] Inventory response did not match the authorized tenant')
        return { rows: [], status: 'unavailable' }
      }
      const row = asInventoryRow(raw)
      if (row) allRows.push(row)
    }

    skipToken = payload.skipToken ?? null
    pageCount += 1
  } while (skipToken && pageCount < AGENT_INVENTORY_MAX_PAGES)

  return { rows: allRows, status: skipToken ? 'truncated' : 'ok' }
}

function statusFromError(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' ? status : null
}

/** The Dataverse error code (for example 0x80040220), never the message, which can name users and roles. */
function dataverseErrorCode(error: unknown): string | null {
  const body = (error as { body?: unknown } | null)?.body
  if (typeof body !== 'string') return null
  try {
    const code = (JSON.parse(body) as { error?: { code?: unknown } }).error?.code
    return typeof code === 'string' && /^0x[0-9a-f]{8}$/i.test(code) ? code : null
  } catch {
    return null
  }
}

/**
 * Classifies a failed transcripts read. The bots read in the same environment already succeeded with this
 * token, so a 403 here means the signed-in user lacks read on the Conversation Transcript table.
 */
function classifyTranscriptFailure(error: unknown): TranscriptStatus {
  const status = statusFromError(error)
  const code = dataverseErrorCode(error)
  logger.warn(`[copilot-studio/agents] Dataverse transcripts read failed (${status ?? 'network'}${code ? ` ${code}` : ''})`)
  if (status === 403) return 'forbidden'
  if (status === 401) return 'reauth_required'
  if (status === 404) return 'not_applicable'
  return 'unavailable'
}

async function getDataverseAgentEnrichmentForEnv(instanceUrl: string): Promise<EnvironmentEnrichment> {
  const map = new Map<string, DataverseAgentEnrichment>()
  const unavailable = (status: EnvironmentEnrichment['status']): EnvironmentEnrichment => ({
    agents: map,
    status,
    transcripts: 'unavailable',
  })

  let token: string | null
  try {
    token = await getDataverseTokenForUser(instanceUrl)
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) {
      // A consent gap is an administrator task; signing in again cannot fix it.
      return unavailable(error.reason === 'consent_required' ? 'consent_required' : 'reauth_required')
    }
    return unavailable('unavailable')
  }
  if (!token) return unavailable('unavailable')

  const select = [
    'botid',
    'name',
    'schemaname',
    'runtimeprovider',
    'publishedon',
    'statecode',
    'statuscode',
    'createdon',
    'modifiedon',
    'authenticationmode',
    'authenticationtrigger',
    'accesscontrolpolicy',
    'authorizedsecuritygroupids',
    'language',
    'ismanaged',
    'solutionid',
    'origin',
    'componentstate',
    'supportedlanguages',
    '_ownerid_value',
    '_createdby_value',
    '_modifiedby_value',
    '_publishedby_value',
    'iconbase64',
  ].join(',')

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
  }

  let bots: DataverseBotRow[] = []
  let botsTruncated = false
  try {
    const walk = await walkODataPages<DataverseBotRow>({
      initialUrl: `${instanceUrl}/api/data/v9.2/bots?$select=${select}&$orderby=${encodeURIComponent('name asc')}`,
      pathPrefix: '/api/data/',
      maxPages: AGENT_DATAVERSE_MAX_PAGES,
      label: 'copilot-studio/agents/bots',
      fetchPage: (url) =>
        fetchODataJson<ODataPage<DataverseBotRow>>(url, {
          headers: {
            ...headers,
            Prefer: `odata.include-annotations="${OWNER_ANNOTATIONS}"`,
          },
          timeoutMs: 30_000,
        }),
    })
    bots = walk.items
    botsTruncated = walk.truncated
  } catch (error) {
    const status = statusFromError(error)
    logger.warn(`[copilot-studio/agents] Dataverse bots read failed (${status ?? 'network'})`)
    return unavailable(status === 401 || status === 403 ? 'forbidden' : 'unavailable')
  }

  const countsByBot = new Map<string, number>()
  const daysByBot = new Map<string, number[]>()
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  let transcripts: TranscriptStatus = 'unavailable'

  try {
    const now = Date.now()
    const dayMs = 24 * 60 * 60 * 1000
    const walk = await walkODataPages<{ _bot_conversationtranscriptid_value?: string | null; createdon?: string | null }>({
      initialUrl:
        `${instanceUrl}/api/data/v9.2/conversationtranscripts` +
        `?$select=_bot_conversationtranscriptid_value,createdon&$filter=${encodeURIComponent(`createdon ge ${cutoff}`)}`,
      pathPrefix: '/api/data/',
      maxPages: AGENT_TRANSCRIPT_MAX_PAGES,
      collect: false,
      onError: 'partial',
      label: 'copilot-studio/agents/transcripts',
      fetchPage: (url) =>
        fetchODataJson<ODataPage<{ _bot_conversationtranscriptid_value?: string | null; createdon?: string | null }>>(url, {
          headers: { ...headers, Prefer: 'odata.maxpagesize=5000' },
          timeoutMs: 20_000,
        }),
      onPage: (rows) => {
        for (const row of rows) {
          const botId = toOptionalString(row._bot_conversationtranscriptid_value)
          if (!botId) continue
          countsByBot.set(botId, (countsByBot.get(botId) ?? 0) + 1)
          if (!daysByBot.has(botId)) daysByBot.set(botId, new Array<number>(SPARKLINE_DAYS).fill(0))
          const timestamp = row.createdon ? Date.parse(row.createdon) : NaN
          if (!Number.isFinite(timestamp)) continue
          const daysAgo = Math.floor((now - timestamp) / dayMs)
          if (daysAgo < 0 || daysAgo >= SPARKLINE_DAYS) continue
          const bins = daysByBot.get(botId)
          if (bins) bins[SPARKLINE_DAYS - 1 - daysAgo] += 1
        }
      },
    })
    if (walk.complete) transcripts = 'ok'
    else if (walk.pagesFetched > 0) transcripts = 'truncated'
    else transcripts = classifyTranscriptFailure(walk.error)
  } catch (error) {
    transcripts = classifyTranscriptFailure(error)
  }
  const transcriptsKnown = transcripts === 'ok' || transcripts === 'truncated'

  for (const bot of bots) {
    const botId = toOptionalString(bot.botid)
    if (!botId) continue
    const owner = parseBotOwner(bot)
    map.set(botId.toLowerCase(), {
      botid: botId,
      name: toOptionalString(bot.name) ?? 'Unnamed agent',
      statecode: typeof bot.statecode === 'number' ? bot.statecode : null,
      statuscode: typeof bot.statuscode === 'number' ? bot.statuscode : null,
      publishedon: toOptionalString(bot.publishedon),
      createdon: toOptionalString(bot.createdon) ?? '',
      modifiedon: toOptionalString(bot.modifiedon) ?? '',
      runtimeprovider: typeof bot.runtimeprovider === 'number' ? bot.runtimeprovider : null,
      schemaname: toOptionalString(bot.schemaname),
      authenticationmode: typeof bot.authenticationmode === 'number' ? bot.authenticationmode : null,
      authenticationtrigger: typeof bot.authenticationtrigger === 'number' ? bot.authenticationtrigger : null,
      accesscontrolpolicy: typeof bot.accesscontrolpolicy === 'number' ? bot.accesscontrolpolicy : null,
      authorizedsecuritygroupids: toOptionalString(bot.authorizedsecuritygroupids),
      language: typeof bot.language === 'number' ? bot.language : null,
      ismanaged: typeof bot.ismanaged === 'boolean' ? bot.ismanaged : null,
      solutionid: toOptionalString(bot.solutionid),
      origin: toOptionalString(bot.origin),
      componentstate: typeof bot.componentstate === 'number' ? bot.componentstate : null,
      supportedlanguages: toOptionalString(bot.supportedlanguages),
      ownerId: owner.id,
      ownerDisplayName: owner.displayName,
      ownerType: owner.type,
      createdById: toOptionalString(bot._createdby_value),
      createdByDisplayName: toOptionalString(bot['_createdby_value@OData.Community.Display.V1.FormattedValue']),
      modifiedById: toOptionalString(bot._modifiedby_value),
      modifiedByDisplayName: toOptionalString(bot['_modifiedby_value@OData.Community.Display.V1.FormattedValue']),
      publishedById: toOptionalString(bot._publishedby_value),
      publishedByDisplayName: toOptionalString(bot['_publishedby_value@OData.Community.Display.V1.FormattedValue']),
      iconbase64: toOptionalString(bot.iconbase64),
      transcriptCount30d: transcriptsKnown ? (countsByBot.get(botId) ?? 0) : null,
      transcriptCountTruncated: transcripts === 'truncated',
      transcriptsByDay: transcriptsKnown
        ? (daysByBot.get(botId) ?? new Array<number>(SPARKLINE_DAYS).fill(0))
        : null,
    })
  }

  return { agents: map, status: botsTruncated ? 'unavailable' : 'ok', transcripts }
}

function toAgentResponse(
  inventory: InventoryAgentRow,
  environment: EnvironmentMeta | null,
  enrichment: DataverseAgentEnrichment | null
): Record<string, unknown> {
  const inventoryIsManaged = toOptionalBool(inventory.isManaged)
  const inventoryIsCli = toOptionalBool(inventory.isCLIAgent)
  const inventoryIsQuarantined = toOptionalBool(inventory.isQuarantined)
  const webSearchEnabled = toOptionalBool(inventory.isWebSearchEnabledForKnowledge)
  const viewers = toSharing(inventory.sharedWithViewers)
  const editors = toSharing(inventory.sharedWithEditors)
  const harness = resolveAgentHarness(inventory)

  return {
    botid: inventory.agentId,
    name: enrichment?.name ?? inventory.agentName ?? 'Unnamed agent',
    statecode: enrichment?.statecode ?? null,
    statuscode: enrichment?.statuscode ?? null,
    dataverseEnriched: enrichment != null,
    publishedon: enrichment?.publishedon ?? inventory.lastPublishedAt ?? null,
    createdon: enrichment?.createdon ?? inventory.createdAt ?? '',
    modifiedon: enrichment?.modifiedon ?? inventory.lastPublishedAt ?? inventory.createdAt ?? '',
    runtimeprovider: enrichment?.runtimeprovider ?? null,
    schemaname: enrichment?.schemaname ?? inventory.schemaName ?? null,
    description: null,
    authenticationmode: enrichment?.authenticationmode ?? null,
    authenticationtrigger: enrichment?.authenticationtrigger ?? null,
    accesscontrolpolicy: enrichment?.accesscontrolpolicy ?? null,
    authorizedsecuritygroupids: enrichment?.authorizedsecuritygroupids ?? null,
    language: enrichment?.language ?? null,
    ismanaged: enrichment?.ismanaged ?? inventoryIsManaged,
    solutionid: enrichment?.solutionid ?? null,
    origin: enrichment?.origin ?? null,
    componentstate: enrichment?.componentstate ?? null,
    supportedlanguages: enrichment?.supportedlanguages ?? null,
    ownerId: enrichment?.ownerId ?? inventory.ownerId ?? null,
    ownerDisplayName: enrichment?.ownerDisplayName ?? null,
    ownerType: enrichment?.ownerType ?? null,
    createdById: enrichment?.createdById ?? inventory.createdBy ?? null,
    createdByDisplayName: enrichment?.createdByDisplayName ?? null,
    modifiedById: enrichment?.modifiedById ?? null,
    modifiedByDisplayName: enrichment?.modifiedByDisplayName ?? null,
    publishedById: enrichment?.publishedById ?? null,
    publishedByDisplayName: enrichment?.publishedByDisplayName ?? null,
    isQuarantined: inventoryIsQuarantined,
    quarantinedAt: inventory.quarantinedAt ?? null,
    entraAppId: inventory.entraAppId ?? null,
    entraAgentId: inventory.entraAgentId ?? null,
    entraAgentBlueprintId: inventory.entraAgentBlueprintId ?? null,
    aiModel: inventory.model ?? null,
    channels: toStringArray(inventory.channels),
    orchestration: inventory.orchestration ?? null,
    authentication: inventory.authentication ?? null,
    createdIn: inventory.createdIn ?? enrichment?.origin ?? null,
    inventorySchemaName: inventory.schemaName ?? null,
    inventoryIsManaged: inventoryIsManaged,
    inventoryOwnerId: inventory.ownerId ?? null,
    inventoryCreatedBy: inventory.createdBy ?? null,
    inventoryLastPublishedAt: inventory.lastPublishedAt ?? null,
    sharedWithViewersUserCount: viewers?.userCount ?? null,
    sharedWithViewersGroupCount: viewers?.groupCount ?? null,
    sharedWithViewersEntireTenant: viewers?.entireTenant ?? null,
    sharedWithEditorsUserCount: editors?.userCount ?? null,
    sharedWithEditorsGroupCount: editors?.groupCount ?? null,
    distinctConnectors: inventory.capabilitiesCounts.distinctPowerPlatformConnectors ?? null,
    distinctConnectorOps: inventory.capabilitiesCounts.distinctPowerPlatformConnectorsOperations ?? null,
    isWebSearchEnabledForKnowledge: webSearchEnabled,
    isCLIAgent: inventoryIsCli,
    harness: harness.value,
    harnessDerived: harness.derived,
    lastUsed: inventory.lastUsed,
    environmentId: inventory.environmentId,
    environmentDisplayName: environment?.displayName ?? inventory.environmentId,
    instanceUrl: environment?.instanceUrl ?? '',
    transcriptCount30d: enrichment?.transcriptCount30d ?? null,
    transcriptCountTruncated: enrichment?.transcriptCountTruncated ?? false,
    transcriptsByDay: enrichment?.transcriptsByDay ?? null,
    iconbase64: enrichment?.iconbase64 ?? null,
    accentcolor: null,
  }
}

interface AgentsPayload {
  agents: Record<string, unknown>[]
  meta: CopilotStudioAgentsMeta
  fetchedAt: string
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url)
    if (searchParams.getAll('tenant').length > 1) {
      return NextResponse.json({ error: 'Select one inventory tenant.' }, { status: 400 })
    }
    const { tenantId } = await authorizeInventoryTenant(searchParams.get('tenant') ?? undefined)
    const instanceUrl = searchParams.get('instanceUrl')
    const bypassCache = searchParams.get('refresh') === '1'

    if (instanceUrl && !isValidDataverseUrl(instanceUrl)) {
      return NextResponse.json(
        { error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' },
        { status: 400 }
      )
    }

    const cacheKey = scopeCacheKey('copilot-studio:agents', session, {
      tenantId,
      instanceUrl: instanceUrl ? normalizeInstanceUrl(instanceUrl) : null,
    })
    if (!bypassCache) {
      const cached = await readCachedValue<AgentsPayload>(cacheKey)
      if (cached) return NextResponse.json(cached)
    }

    const [environmentsResult, inventoryResult] = await Promise.all([getEnvironments(), fetchInventoryAgents(tenantId)])
    if (inventoryResult.status === 'forbidden') {
      return NextResponse.json(
        {
          error:
            'Power Platform denied access to the agent inventory. Verify the selected tenant and your active ' +
            'Power Platform Administrator role (activate it in PIM if required), then sign out and back in. ' +
            "If access is still denied, ask an Entra administrator to check this app's delegated Power Platform permissions.",
          code: 'inventory_forbidden',
          requiresAdminRole: true,
          details: 'Power Platform inventory access was denied in the selected tenant. Verify your active Power Platform Administrator role (including PIM) and delegated permissions, then sign out and sign back in.',
        },
        { status: 403 }
      )
    }
    if (inventoryResult.status === 'unavailable') {
      // An unreadable inventory must not look like a tenant with no agents.
      return NextResponse.json(
        { error: 'The Power Platform inventory could not be read. Try again shortly.', code: 'inventory_unavailable' },
        { status: 502 }
      )
    }

    const issues: CopilotStudioAgentsIssue[] = []
    if (inventoryResult.status === 'partial' || inventoryResult.status === 'truncated') {
      issues.push({ scope: 'inventory', code: inventoryResult.status })
    }
    if (environmentsResult.status === 'unavailable') {
      issues.push({ scope: 'environments', code: 'unavailable' })
    }

    const environments = environmentsResult.environments
    const environmentsById = new Map(environments.map((env) => [env.environmentId.toLowerCase(), env]))

    let filteredInventoryAgents = inventoryResult.rows
    if (instanceUrl) {
      const normalizedRequested = normalizeInstanceUrl(instanceUrl)
      const matchedEnv = environments.find((env) => normalizeInstanceUrl(env.instanceUrl) === normalizedRequested)
      if (matchedEnv) {
        filteredInventoryAgents = inventoryResult.rows.filter(
          (agent) => agent.environmentId.toLowerCase() === matchedEnv.environmentId.toLowerCase()
        )
      } else {
        const fallbackEnrichment = await getDataverseAgentEnrichmentForEnv(instanceUrl)
        if (fallbackEnrichment.status !== 'ok') {
          issues.push({ scope: 'dataverse', code: fallbackEnrichment.status })
        }
        filteredInventoryAgents = inventoryResult.rows.filter((agent) =>
          fallbackEnrichment.agents.has(agent.agentId.toLowerCase())
        )
      }
    }

    const uniqueEnvironmentIds = [...new Set(filteredInventoryAgents.map((agent) => agent.environmentId.toLowerCase()))]
    const enrichmentResults = await mapWithConcurrency(uniqueEnvironmentIds, ENRICHMENT_CONCURRENCY, async (environmentId) => {
      const env = environmentsById.get(environmentId)
      if (!env) return null
      return getDataverseAgentEnrichmentForEnv(env.instanceUrl)
    })

    const enrichmentByEnvironment = new Map<string, Map<string, DataverseAgentEnrichment>>()
    uniqueEnvironmentIds.forEach((environmentId, index) => {
      const env = environmentsById.get(environmentId)
      const issueScope = { environmentId, environmentName: env?.displayName ?? environmentId }
      const result = enrichmentResults[index]
      if (!env) {
        // When the environment list itself failed, that single issue already explains this.
        if (environmentsResult.status === 'ok') issues.push({ scope: 'dataverse', code: 'unavailable', ...issueScope })
        return
      }
      if (!result || !result.ok) {
        issues.push({ scope: 'dataverse', code: 'unavailable', ...issueScope })
        return
      }
      const enrichment = result.value
      if (!enrichment) return
      enrichmentByEnvironment.set(environmentId, enrichment.agents)
      if (enrichment.status !== 'ok') {
        issues.push({ scope: 'dataverse', code: enrichment.status, ...issueScope })
      } else if (enrichment.transcripts !== 'ok' && enrichment.transcripts !== 'not_applicable') {
        issues.push({ scope: 'transcripts', code: enrichment.transcripts, ...issueScope })
      }
    })

    const agents = filteredInventoryAgents
      .map((inventoryAgent) => {
        const environment = environmentsById.get(inventoryAgent.environmentId.toLowerCase()) ?? null
        const enrichment = enrichmentByEnvironment
          .get(inventoryAgent.environmentId.toLowerCase())
          ?.get(inventoryAgent.agentId.toLowerCase()) ?? null
        return toAgentResponse(inventoryAgent, environment, enrichment)
      })
      .sort((left, right) => {
        const leftModified = Date.parse(String(left.modifiedon ?? ''))
        const rightModified = Date.parse(String(right.modifiedon ?? ''))
        return (Number.isFinite(rightModified) ? rightModified : 0) - (Number.isFinite(leftModified) ? leftModified : 0)
      })

    const payload: AgentsPayload = {
      agents,
      meta: { complete: issues.length === 0, issues },
      fetchedAt: new Date().toISOString(),
    }
    // A partial or empty result is never cached, so the next request retries the failed sources.
    if (payload.meta.complete && agents.length > 0) {
      await writeCachedValue(cacheKey, payload, AGENT_CACHE_TTL_SECONDS)
    }
    return NextResponse.json(payload)
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) {
      const mfa = /\bAADSTS(?:50076|50079)\b/.test(error.message)
      const requiredScopes = error.requiredScopes?.filter(scope =>
        scope === 'https://service.powerapps.com/.default' || scope === 'https://api.powerplatform.com/.default')
      const resource = requiredScopes?.includes('https://service.powerapps.com/.default')
        ? 'Power Apps service (environment discovery)' : 'Power Platform inventory (ResourceQuery.Resources.Read)'
      const details = mfa
        ? 'Microsoft requires MFA. Complete interactive Azure sign-in with the same account in the intended tenant, then retry. If this continues, ask your administrator to review Conditional Access requirements.'
        : error.reason === 'consent_required'
          ? `An administrator must grant this app delegated consent for ${resource} in the signed-in tenant. Once approved, sign out and sign back in, then reload agents.`
          : error.reason === 'obo_failed'
            ? 'Microsoft could not complete delegated sign-in. Sign out and sign back in to the intended tenant, completing any MFA prompts. If this continues, ask your administrator to review tenant sign-in policies.'
            : 'Your delegated sign-in is missing or expired. Sign out and sign back in to the intended tenant, then reload agents.'
      logger.warn('[copilot-studio/agents] Delegated sign-in recovery required', { reason: error.reason, mfa })
      return NextResponse.json({
        error: 'reauth_required', reason: error.reason, details,
        ...(requiredScopes?.length ? { requiredScopes } : {}),
        ...(error.reason === 'consent_required' ? { consentRequired: true } : {}),
        ...(mfa || error.reason === 'obo_failed' ? { interactionRequired: true } : {}),
      }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
    }
    return toClientError(error, {
      fallback: error instanceof UnsupportedInventoryTenantError
        ? 'Select the signed-in account tenant to load agents. Secondary-tenant delegated inventory is not supported.'
        : 'Unable to load agents. Verify your tenant access and try again.',
      logPrefix: 'copilot-studio/agents',
    })
  }
}
