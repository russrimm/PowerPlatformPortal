/**
 * Flow owner lookup for the Power Platform usage page.
 *
 * The `PowerAutomateUsage` dataset reports a flow by ID only. The owner comes from two reads, both
 * with the caller's delegated tokens:
 *   1. Power Platform inventory (`POST /resourcequery/resources/query`, `PowerPlatformResources`)
 *      returns `properties.ownerId`, the Entra object ID of each flow's owner.
 *   2. Microsoft Graph `directoryObjects/getByIds` turns those IDs into display names. It is asked
 *      for users and service principals, so an app-owned flow resolves to the app's name.
 *
 * A failure is reported in `status`/`reason` and on each affected flow; it never becomes an empty
 * owner. Only complete lookups are cached.
 */

import 'server-only'

import { createHash } from 'node:crypto'
import { z } from 'zod'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { readCachedValue, scopeCacheKey, writeCachedValue, keyForRefresh } from '@/lib/cache'
import { fetchWithTimeout } from '@/lib/fetchWithTimeout'
import { parseRetryAfter, sleep } from '@/lib/graphFetch'
import { getGraphClientForUser } from '@/lib/graphClient'
import { logger } from '@/lib/logger'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { GUID_RE } from '@/lib/validators'
import {
  findUsageResourceIdColumn,
  normalizeFlowId,
  type FlowOwner,
  type FlowOwnerLookup,
  type FlowOwnerLookupReason,
  type FlowOwnerPrincipalType,
} from '@/lib/power-platform/usageFlowOwners'

const FLOW_TYPES = [
  'microsoft.powerautomate/cloudflows',
  'microsoft.powerautomate/agentflows',
  'microsoft.powerautomate/m365agentflows',
] as const

/** Flow IDs per inventory query. The query lists them inline, so the size is bounded. */
const INVENTORY_CHUNK_SIZE = 200
const INVENTORY_CONCURRENCY = 2
const INVENTORY_TIMEOUT_MS = 20_000
const INVENTORY_MAX_ATTEMPTS = 3
const INVENTORY_MAX_RETRY_WAIT_MS = 5_000
/** `directoryObjects/getByIds` accepts up to 1,000 IDs per request. */
const DIRECTORY_CHUNK_SIZE = 1_000
const DIRECTORY_TIMEOUT_MS = 15_000
const DIRECTORY_RETRY_BUDGET_MS = 5_000
const CACHE_TTL_SECONDS = 5 * 60
const NIL_GUID = '00000000-0000-0000-0000-000000000000'

const InventoryRowSchema = z.object({
  flowId: z.string(),
  ownerId: z.string().nullish(),
})

const InventoryResponseSchema = z.object({
  data: z.array(z.unknown()),
  skipToken: z.string().nullish(),
  totalRecords: z.number().nullish(),
})

const DirectoryResponseSchema = z.object({
  value: z.array(
    z.object({
      id: z.string(),
      '@odata.type': z.string().nullish(),
      displayName: z.string().nullish(),
      userPrincipalName: z.string().nullish(),
    }),
  ),
})

interface DirectoryPrincipal {
  displayName?: string
  userPrincipalName?: string
  principalType?: FlowOwnerPrincipalType
}

/** Owner ID per flow ('' when inventory lists the flow with no owner), keyed by lowercase flow ID. */
type InventoryOwners = Map<string, string>

type InventoryChunkResult =
  | { ok: true; owners: InventoryOwners }
  | { ok: false; reason: Extract<FlowOwnerLookupReason, 'inventory-denied' | 'inventory-failed'> }

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

/** Distinct, valid flow IDs from usage rows, plus the column they came from. */
export function flowIdsFromUsageRows(rows: ReadonlyArray<Record<string, unknown>>): {
  column: string | null
  ids: string[]
} {
  const columns = new Set<string>()
  for (const row of rows) for (const key of Object.keys(row)) columns.add(key)
  const column = findUsageResourceIdColumn([...columns])
  if (!column) return { column: null, ids: [] }

  const ids = new Set<string>()
  for (const row of rows) {
    const id = normalizeFlowId(row[column])
    if (id) ids.add(id)
  }
  return { column, ids: [...ids] }
}

/** The inventory query for a chunk of flow IDs. IDs are validated GUIDs, so they cannot alter the query. */
export function buildFlowOwnerQuery(flowIds: readonly string[]) {
  return {
    TableName: 'PowerPlatformResources',
    Clauses: [
      {
        $type: 'where',
        FieldName: 'type',
        Operator: 'in~',
        Values: FLOW_TYPES.map((type) => `'${type}'`),
      },
      {
        $type: 'where',
        FieldName: 'name',
        Operator: 'in~',
        Values: flowIds.map((id) => `'${id}'`),
      },
      {
        $type: 'project',
        FieldList: ['flowId = name', 'ownerId = tostring(properties.ownerId)'],
      },
    ],
  }
}

async function postInventory(body: unknown, token: string): Promise<Response> {
  let response: Response | undefined
  for (let attempt = 1; attempt <= INVENTORY_MAX_ATTEMPTS; attempt += 1) {
    response = await fetchWithTimeout(
      INVENTORY_QUERY_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
      },
      { timeoutMs: INVENTORY_TIMEOUT_MS },
    )
    const throttled = response.status === 429 || response.status === 503
    if (!throttled || attempt === INVENTORY_MAX_ATTEMPTS) return response

    await response.body?.cancel().catch(() => undefined)
    const wait = parseRetryAfter(response.headers.get('Retry-After')) ?? attempt * 1_000
    await sleep(Math.min(wait, INVENTORY_MAX_RETRY_WAIT_MS))
  }
  return response as Response
}

async function queryInventoryChunk(flowIds: readonly string[], token: string): Promise<InventoryChunkResult> {
  let response: Response
  try {
    response = await postInventory(buildFlowOwnerQuery(flowIds), token)
  } catch (error) {
    logger.warn('[PP Usage Owners] Inventory request failed', {
      error: error instanceof Error ? error.name : 'unknown',
    })
    return { ok: false, reason: 'inventory-failed' }
  }

  if (!response.ok) {
    // The upstream body is never logged or returned: only the status decides the reason.
    await response.body?.cancel().catch(() => undefined)
    logger.warn('[PP Usage Owners] Inventory rejected the request', { status: response.status })
    const denied = response.status === 401 || response.status === 403
    return { ok: false, reason: denied ? 'inventory-denied' : 'inventory-failed' }
  }

  const parsed = InventoryResponseSchema.safeParse(await response.json().catch(() => null))
  if (!parsed.success) {
    logger.warn('[PP Usage Owners] Inventory returned an unexpected payload')
    return { ok: false, reason: 'inventory-failed' }
  }
  // More rows than this page returned: a missing flow is then not proof it is absent.
  const { data, skipToken, totalRecords } = parsed.data
  if (skipToken || (typeof totalRecords === 'number' && totalRecords > data.length)) {
    logger.warn('[PP Usage Owners] Inventory returned a partial page')
    return { ok: false, reason: 'inventory-failed' }
  }

  const owners: InventoryOwners = new Map()
  for (const raw of data) {
    const row = InventoryRowSchema.safeParse(raw)
    if (!row.success) {
      logger.warn('[PP Usage Owners] Inventory returned a row without a flow ID')
      return { ok: false, reason: 'inventory-failed' }
    }
    owners.set(row.data.flowId.toLowerCase(), (row.data.ownerId ?? '').trim().toLowerCase())
  }
  return { ok: true, owners }
}

type DirectoryOutcome =
  | { ok: true; principals: Map<string, DirectoryPrincipal> }
  | {
      ok: false
      principals: Map<string, DirectoryPrincipal>
      reason: Extract<FlowOwnerLookupReason, 'directory-reauth-required' | 'directory-denied' | 'directory-failed'>
      consentRequired?: boolean
    }

function principalType(odataType: string | null | undefined): FlowOwnerPrincipalType | undefined {
  if (odataType === '#microsoft.graph.user') return 'user'
  if (odataType === '#microsoft.graph.servicePrincipal') return 'servicePrincipal'
  return undefined
}

/** Resolves owner object IDs to display names. IDs Graph does not return are absent from the map. */
async function resolveDirectoryPrincipals(ownerIds: readonly string[]): Promise<DirectoryOutcome> {
  const principals = new Map<string, DirectoryPrincipal>()
  if (ownerIds.length === 0) return { ok: true, principals }

  let graph: Awaited<ReturnType<typeof getGraphClientForUser>>
  try {
    graph = await getGraphClientForUser()
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) {
      logger.warn('[PP Usage Owners] Directory lookup needs delegated sign-in', { reason: error.reason })
      return {
        ok: false,
        principals,
        reason: 'directory-reauth-required',
        ...(error.consentRequired ? { consentRequired: true } : {}),
      }
    }
    logger.warn('[PP Usage Owners] Directory client unavailable')
    return { ok: false, principals, reason: 'directory-failed' }
  }

  let failure: Extract<DirectoryOutcome, { ok: false }>['reason'] | null = null
  for (const ids of chunk(ownerIds, DIRECTORY_CHUNK_SIZE)) {
    try {
      const response = await graph
        .api('/directoryObjects/getByIds')
        .timeout(DIRECTORY_TIMEOUT_MS)
        .retryBudget(DIRECTORY_RETRY_BUDGET_MS)
        .post<unknown>({ ids, types: ['user', 'servicePrincipal'] })
      const parsed = DirectoryResponseSchema.safeParse(response)
      if (!parsed.success) {
        logger.warn('[PP Usage Owners] Directory lookup returned an unexpected payload')
        failure ??= 'directory-failed'
        continue
      }
      for (const principal of parsed.data.value) {
        principals.set(principal.id.toLowerCase(), {
          ...(principal.displayName ? { displayName: principal.displayName } : {}),
          ...(principal.userPrincipalName ? { userPrincipalName: principal.userPrincipalName } : {}),
          ...(principalType(principal['@odata.type']) ? { principalType: principalType(principal['@odata.type']) } : {}),
        })
      }
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status
      logger.warn('[PP Usage Owners] Directory lookup failed', { status: typeof status === 'number' ? status : undefined })
      failure ??= status === 401 || status === 403 ? 'directory-denied' : 'directory-failed'
    }
  }
  return failure ? { ok: false, principals, reason: failure } : { ok: true, principals }
}

/** Looks up the owner of each flow. Never throws for a provider failure; the result says what is unknown. */
export async function lookupFlowOwners(
  flowIds: readonly string[],
  options: { powerPlatformToken: string },
): Promise<FlowOwnerLookup> {
  const ids = [...new Set(flowIds.map((id) => id.toLowerCase()))]
  const owners: Record<string, FlowOwner> = {}
  if (ids.length === 0) return { status: 'complete', requested: 0, owners }

  const chunks = chunk(ids, INVENTORY_CHUNK_SIZE)
  const results: InventoryChunkResult[] = []
  for (const group of chunk(chunks, INVENTORY_CONCURRENCY)) {
    results.push(...(await Promise.all(group.map((flowIds) => queryInventoryChunk(flowIds, options.powerPlatformToken)))))
  }

  const failedReasons: FlowOwnerLookupReason[] = []
  const ownerIdByFlow = new Map<string, string>()
  chunks.forEach((flowChunk, index) => {
    const result = results[index]
    if (!result.ok) {
      failedReasons.push(result.reason)
      for (const id of flowChunk) owners[id] = { state: 'lookup-failed' }
      return
    }
    for (const id of flowChunk) {
      const ownerId = result.owners.get(id)
      if (ownerId === undefined) owners[id] = { state: 'flow-not-found' }
      else if (!ownerId || ownerId === NIL_GUID) owners[id] = { state: 'no-owner' }
      else ownerIdByFlow.set(id, ownerId)
    }
  })

  const validOwnerIds = [...new Set([...ownerIdByFlow.values()].filter((id) => GUID_RE.test(id)))]
  const directory = await resolveDirectoryPrincipals(validOwnerIds)

  for (const [flowId, ownerId] of ownerIdByFlow) {
    const principal = directory.principals.get(ownerId)
    const name = principal?.displayName ?? principal?.userPrincipalName
    if (principal && name) {
      owners[flowId] = { state: 'resolved', ownerId, ...principal }
    } else if (principal) {
      owners[flowId] = { state: 'name-lookup-failed', ownerId }
    } else if (directory.ok || !GUID_RE.test(ownerId)) {
      // Graph answered without this ID, or the ID is not an object ID at all: the account is gone.
      owners[flowId] = { state: 'account-not-found', ownerId }
    } else {
      owners[flowId] = { state: 'name-lookup-failed', ownerId }
    }
  }

  const base = { requested: ids.length, owners }
  if (failedReasons.length === chunks.length) return { status: 'unavailable', reason: failedReasons[0], ...base }
  if (failedReasons.length > 0) return { status: 'partial', reason: failedReasons[0], ...base }
  if (!directory.ok) {
    return {
      status: 'partial',
      reason: directory.reason,
      ...(directory.consentRequired ? { consentRequired: true } : {}),
      ...base,
    }
  }
  return { status: 'complete', ...base }
}

/**
 * Owner lookup for the flows in a Power Automate usage page, cached per caller for five minutes.
 * `forceRefresh` drops the caller's entry first. Returns null when there is nothing to look up.
 */
export async function loadUsageFlowOwners(params: {
  rows: ReadonlyArray<Record<string, unknown>>
  powerPlatformToken: string
  session: Parameters<typeof scopeCacheKey>[1]
  forceRefresh: boolean
}): Promise<FlowOwnerLookup | null> {
  const { rows, powerPlatformToken, session, forceRefresh } = params
  if (rows.length === 0) return null

  const { column, ids } = flowIdsFromUsageRows(rows)
  if (!column) return { status: 'unavailable', reason: 'resource-id-missing', requested: 0, owners: {} }

  const digest = createHash('sha256').update([...ids].sort().join(',')).digest('hex').slice(0, 32)
  const cacheKey = await keyForRefresh(scopeCacheKey('power-platform:usage-flow-owners', session, { digest }), forceRefresh)

  const cached = await readCachedValue<FlowOwnerLookup>(cacheKey)
  if (cached) return cached

  let lookup: FlowOwnerLookup
  try {
    lookup = await lookupFlowOwners(ids, { powerPlatformToken })
  } catch (error) {
    // Owners are enrichment: an unexpected fault must not fail the usage rows that already loaded.
    logger.error('[PP Usage Owners] Owner lookup threw', { error: error instanceof Error ? error.name : 'unknown' })
    return { status: 'unavailable', reason: 'inventory-failed', requested: ids.length, owners: {} }
  }
  if (lookup.status === 'complete') await writeCachedValue(cacheKey, lookup, CACHE_TTL_SECONDS)
  return lookup
}
