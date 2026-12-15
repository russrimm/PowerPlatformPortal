/**
 * Read-only data collection for flow migration readiness.
 *
 * Every call here is a GET with a delegated token. Nothing is created, migrated,
 * exported, or imported. Sources:
 *
 *   Flow admin API  GET .../scopes/admin/environments/{env}/v2/flows
 *                   GET .../scopes/admin/environments/{env}/v2/flows?exclude=excludeSolutionCloudFlows
 *                   GET .../scopes/admin/environments/{env}/flows/{flow}
 *   Dataverse       GET /api/data/v9.2/solutioncomponents (componenttype 29) and /solutions
 *   Data policies   the existing DLP impact collectors (BAP and Power Platform API reads)
 *
 * The admin flow API does not return flow definitions, so nothing that needs a
 * definition (endpoints, child flow actions beyond the summary) is read.
 */

import 'server-only'

import { fetchWithRetry, parseRetryAfter } from '@/lib/graphFetch'
import { getDataverseTokenForUser, getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import { logger } from '@/lib/logger'
import { summarizeFlowTriggers } from '@/app/power-platform/flows/flowTriggerSummary'

import {
  connectorKey,
  normalizeGranularRules,
  normalizePolicy,
  isEnvironmentInScope,
  type RawDlpPolicy,
} from './dlp-impact'
import {
  fetchAcpForEnvironment,
  fetchCertifiedConnectorKeys,
  fetchConnectorConfigurations,
  fetchDlpPolicies,
  getResourceTokens,
} from './dlp-impact-sources'
import {
  composeReadinessResponse,
  isDefaultEnvironmentId,
  mergeConnectorTier,
  normalizeTier,
  type DetailFailure,
  type FlowConnectorFact,
  type FlowFacts,
  type FlowKind,
  type FlowMigrationReadinessResponse,
  type FlowSolutionFact,
  type ReadinessEnvironmentInfo,
  type TargetDlpContext,
  type TargetDlpPolicyContext,
} from './flow-migration-readiness'

const FLOW_BASE = 'https://api.flow.microsoft.com'
const FLOW_API_VERSION = '2016-11-01'
const DATAVERSE_PATH_PREFIX = '/api/data/'

/** Flows read per request, so one large environment cannot fan out without bound. */
export const MAX_FLOWS = 500
/** Flows whose detail is fetched per request. Flows beyond this are listed with details marked skipped. */
export const MAX_DETAIL_FLOWS = 250
const LIST_MAX_PAGES = 20
const DETAIL_CONCURRENCY = 6
const POLICY_CONFIG_CONCURRENCY = 3
const MAX_POLICY_CONFIG_READS = 25
const SOLUTION_MAX_PAGES = 20
const REQUEST_TIMEOUT_MS = 20_000

export class FlowReadError extends Error {
  readonly name = 'FlowReadError'
  constructor(
    readonly status: number,
    readonly retryAfterSeconds?: number
  ) {
    super(`Flow readiness upstream read failed (${status}).`)
  }
}

export interface ReadinessEnvironment {
  id: string
  displayName: string
  instanceUrl: string | null
}

export interface CollectedFlows {
  flows: FlowFacts[]
  list: { complete: boolean; count: number }
  nonSolutionList: { complete: boolean }
  detail: { requested: number; failed: number; throttled: number; skipped: number }
  solutions: 'complete' | 'partial' | 'unavailable' | 'not-applicable'
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

async function getJson(url: string, token: string, signal: AbortSignal | undefined): Promise<unknown> {
  let response: Response
  try {
    response = await fetchWithRetry(
      url,
      {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
          Prefer: 'odata.maxpagesize=5000',
        },
      },
      {
        maxAttempts: 3,
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxDelayMs: 5_000,
        label: 'flow-migration-readiness',
        recordDiagnostics: false,
        maxResponseBytes: 8 * 1024 * 1024,
      }
    )
  } catch (error) {
    if (signal?.aborted) throw error
    // Timeouts and network failures never carry an upstream body into a response.
    throw new FlowReadError(504)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'))
    throw new FlowReadError(response.status, retryAfterMs === null ? undefined : Math.ceil(retryAfterMs / 1000))
  }
  try {
    return response.status === 204 ? {} : await response.json()
  } catch {
    throw new FlowReadError(502)
  }
}

async function walk<T>(
  initialUrl: string,
  token: string,
  signal: AbortSignal | undefined,
  options: { pathPrefix: string; maxPages: number; maxItems?: number; label: string }
) {
  return walkODataPages<T>({
    initialUrl,
    pathPrefix: options.pathPrefix,
    maxPages: options.maxPages,
    maxItems: options.maxItems,
    label: options.label,
    fetchPage: async (url) => {
      const body = await getJson(url, token, signal)
      return (isRecord(body) ? body : {}) as ODataPage<T>
    },
  })
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await worker(items[index])
    }
  })
  await Promise.all(runners)
  return results
}

// ---------------------------------------------------------------------------
// Parsing the admin flow payloads
// ---------------------------------------------------------------------------

function flowKind(properties: JsonRecord): FlowKind {
  const raw = properties.category ?? properties.workflowCategory
  const category = typeof raw === 'number' ? raw : /^\d+$/.test(text(raw)) ? Number(text(raw)) : null
  const label = text(raw).toLowerCase()
  if (category === 6 || label === 'desktopflow' || properties.isDesktopFlow === true) return 'desktop'
  if (category === 4 || label === 'businessprocessflow') return 'businessProcess'
  if (category !== null && category !== 5) return 'other'
  return 'cloud'
}

function connectionEntries(value: unknown): JsonRecord[] | null {
  if (Array.isArray(value)) return value.filter(isRecord)
  if (isRecord(value)) return Object.values(value).filter(isRecord)
  return null
}

/** `null` when the payload did not carry connection references at all. */
export function parseFlowConnectors(value: unknown): FlowConnectorFact[] | null {
  const entries = connectionEntries(value)
  if (entries === null) return null
  const byKey = new Map<string, FlowConnectorFact>()
  for (const entry of entries) {
    const api = isRecord(entry.api) ? entry.api : {}
    const id = text(entry.id) || text(entry.apiId) || text(api.id) || text(api.name)
    const key = connectorKey(id)
    if (!id || !key) continue
    const tier = normalizeTier(entry.tier ?? api.tier)
    const existing = byKey.get(key)
    if (existing) {
      byKey.set(key, { ...existing, tier: mergeConnectorTier(existing.tier, tier) })
    } else {
      byKey.set(key, {
        id,
        displayName: text(entry.displayName) || text(api.displayName) || undefined,
        tier,
      })
    }
  }
  return [...byKey.values()]
}

const CHILD_FLOW_OPERATION = /runchildflow|^workflow$/i
const FLOW_RESOURCE_TYPE = /(^|[./])(flows?|workflows?)$/i

function parseChildFlows(properties: JsonRecord): FlowFacts['childFlows'] {
  const summary = isRecord(properties.definitionSummary) ? properties.definitionSummary : null
  const operations = summary && Array.isArray(summary.operations) ? summary.operations.filter(isRecord) : null
  if (operations === null) return { state: 'unknown', count: 0 }

  let count = 0
  for (const operation of operations) {
    const type = text(operation.type)
    const operationId = text(operation.swaggerOperationId) || text(operation.operationId)
    if (CHILD_FLOW_OPERATION.test(type) || CHILD_FLOW_OPERATION.test(operationId)) count += 1
  }
  const referenced = Array.isArray(properties.referencedResources) ? properties.referencedResources.filter(isRecord) : []
  const referencedFlows = new Set<string>()
  for (const resource of referenced) {
    const type = text(resource.resourceType) || text(resource.type)
    const id = text(resource.id) || text(resource.name) || text(resource.resourceName)
    if (id && FLOW_RESOURCE_TYPE.test(type)) referencedFlows.add(id.toLowerCase())
  }
  count = Math.max(count, referencedFlows.size)
  return count > 0 ? { state: 'detected', count } : { state: 'none-detected', count: 0 }
}

function ownerLabel(properties: JsonRecord): string | null {
  const creator = isRecord(properties.creator) ? properties.creator : {}
  const name = text(creator.userPrincipalName) || text(creator.email)
  if (name) return name
  const objectId = text(creator.objectId) || text(creator.userId)
  return objectId ? `${objectId.slice(0, 8)}…` : null
}

function validDate(value: unknown): string | null {
  const raw = text(value)
  return raw && !Number.isNaN(Date.parse(raw)) ? raw : null
}

interface ParsedFlow {
  id: string
  displayName: string
  properties: JsonRecord
}

function parseListItem(item: unknown): ParsedFlow | null {
  if (!isRecord(item)) return null
  const id = text(item.name)
  if (!id) return null
  const properties = isRecord(item.properties) ? item.properties : {}
  return { id, displayName: text(properties.displayName) || id, properties }
}

function factsFromProperties(
  listed: ParsedFlow,
  detail: JsonRecord | null,
  detailFailure: DetailFailure | null
): Omit<FlowFacts, 'solutionAware' | 'solutions'> {
  const properties = detail ?? listed.properties
  const merged: JsonRecord = { ...listed.properties, ...(detail ?? {}) }
  const triggerSummaries = detail ? summarizeFlowTriggers({ properties: detail }) : []
  const state = text(properties.state) || text(listed.properties.state)
  const suspension = text(properties.flowSuspensionReason)
  return {
    id: listed.id,
    displayName: text(merged.displayName) || listed.displayName,
    kind: flowKind(merged),
    state: state || null,
    suspensionReason: suspension && suspension.toLowerCase() !== 'none' ? suspension : null,
    owner: ownerLabel(merged),
    lastModified: validDate(merged.lastModifiedTime),
    isManaged: detail && typeof detail.isManaged === 'boolean' ? detail.isManaged : null,
    detailFailure,
    connectors: detail ? parseFlowConnectors(detail.connectionReferences) : null,
    triggers: triggerSummaries.length > 0
      ? triggerSummaries.map((summary) => ({ category: summary.category, label: summary.label }))
      : null,
    childFlows: detail ? parseChildFlows(detail) : { state: 'unknown', count: 0 },
  }
}

function detailFailureFor(error: unknown): DetailFailure {
  if (error instanceof FlowReadError) {
    if (error.status === 429) return 'throttled'
    if (error.status === 401 || error.status === 403) return 'denied'
  }
  return 'unavailable'
}

// ---------------------------------------------------------------------------
// Solution membership (Dataverse, optional enrichment)
// ---------------------------------------------------------------------------

interface SolutionComponentRow {
  objectid?: string
  _solutionid_value?: string
}

interface SolutionRow {
  solutionid?: string
  uniquename?: string
  friendlyname?: string
  ismanaged?: boolean
}

async function readSolutionMembership(
  instanceUrl: string,
  signal: AbortSignal | undefined
): Promise<{ state: 'complete' | 'partial' | 'unavailable'; byFlow: Map<string, FlowSolutionFact[]> }> {
  const base = instanceUrl.replace(/\/+$/, '')
  try {
    const token = await getDataverseTokenForUser(base)
    const componentUrl = `${base}/api/data/v9.2/solutioncomponents?${new URLSearchParams({
      $select: 'objectid,_solutionid_value',
      $filter: 'componenttype eq 29',
    })}`
    const solutionUrl = `${base}/api/data/v9.2/solutions?${new URLSearchParams({
      $select: 'solutionid,uniquename,friendlyname,ismanaged',
    })}`
    const [components, solutions] = await Promise.all([
      walk<SolutionComponentRow>(componentUrl, token, signal, {
        pathPrefix: DATAVERSE_PATH_PREFIX,
        maxPages: SOLUTION_MAX_PAGES,
        label: 'flow-migration-readiness:solutioncomponents',
      }),
      walk<SolutionRow>(solutionUrl, token, signal, {
        pathPrefix: DATAVERSE_PATH_PREFIX,
        maxPages: SOLUTION_MAX_PAGES,
        label: 'flow-migration-readiness:solutions',
      }),
    ])
    const solutionById = new Map<string, FlowSolutionFact>()
    for (const row of solutions.items) {
      if (!row.solutionid || !row.uniquename) continue
      solutionById.set(row.solutionid.toLowerCase(), {
        uniqueName: row.uniquename,
        displayName: row.friendlyname || row.uniquename,
        isManaged: row.ismanaged === true,
      })
    }
    const byFlow = new Map<string, FlowSolutionFact[]>()
    for (const row of components.items) {
      const solution = row._solutionid_value ? solutionById.get(row._solutionid_value.toLowerCase()) : undefined
      if (!row.objectid || !solution) continue
      const key = row.objectid.toLowerCase()
      const list = byFlow.get(key) ?? []
      if (!list.some((entry) => entry.uniqueName === solution.uniqueName)) list.push(solution)
      byFlow.set(key, list)
    }
    return { state: components.complete && solutions.complete ? 'complete' : 'partial', byFlow }
  } catch (error) {
    if (signal?.aborted) throw error
    logger.warn('[flow-migration-readiness] Solution membership could not be read', {
      status: error instanceof FlowReadError ? error.status : undefined,
    })
    return { state: 'unavailable', byFlow: new Map() }
  }
}

// ---------------------------------------------------------------------------
// Source flows
// ---------------------------------------------------------------------------

export async function collectSourceFlows(
  source: ReadinessEnvironment,
  signal: AbortSignal | undefined
): Promise<CollectedFlows> {
  const { powerApps: token } = await getResourceTokens()
  const environmentPath = `/providers/Microsoft.ProcessSimple/scopes/admin/environments/${encodeURIComponent(source.id)}/`
  const listUrl = (extra = '') =>
    `${FLOW_BASE}${environmentPath}v2/flows?api-version=${FLOW_API_VERSION}${extra}`

  const [all, nonSolution] = await Promise.all([
    walk<unknown>(listUrl(), token, signal, {
      pathPrefix: environmentPath,
      maxPages: LIST_MAX_PAGES,
      maxItems: MAX_FLOWS,
      label: 'flow-migration-readiness:flows',
    }),
    walk<unknown>(listUrl('&exclude=excludeSolutionCloudFlows'), token, signal, {
      pathPrefix: environmentPath,
      maxPages: LIST_MAX_PAGES,
      maxItems: MAX_FLOWS,
      label: 'flow-migration-readiness:non-solution-flows',
    }).then(
      (result) => result,
      (error: unknown) => {
        if (signal?.aborted || (error instanceof FlowReadError && error.status === 429)) throw error
        return null
      }
    ),
  ])

  const listed = all.items.map(parseListItem).filter((item): item is ParsedFlow => item !== null)
  const nonSolutionIds = new Set(
    (nonSolution?.items ?? []).map(parseListItem).filter((item): item is ParsedFlow => item !== null).map((item) => item.id.toLowerCase())
  )
  const nonSolutionComplete = nonSolution?.complete === true

  const toDetail = listed.slice(0, MAX_DETAIL_FLOWS)
  const details = await mapWithConcurrency(toDetail, DETAIL_CONCURRENCY, async (flow) => {
    try {
      const body = await getJson(
        `${FLOW_BASE}${environmentPath}flows/${encodeURIComponent(flow.id)}?api-version=${FLOW_API_VERSION}`,
        token,
        signal
      )
      const properties = isRecord(body) && isRecord(body.properties) ? body.properties : null
      if (!properties) return { detail: null, failure: 'unavailable' as DetailFailure }
      return { detail: properties, failure: null }
    } catch (error) {
      if (signal?.aborted) throw error
      return { detail: null, failure: detailFailureFor(error) }
    }
  })

  const membership = source.instanceUrl
    ? await readSolutionMembership(source.instanceUrl, signal)
    : { state: 'not-applicable' as const, byFlow: new Map<string, FlowSolutionFact[]>() }

  let failed = 0
  let throttled = 0
  const flows: FlowFacts[] = listed.map((flow, index) => {
    const read = index < toDetail.length ? details[index] : { detail: null, failure: 'skipped' as DetailFailure }
    if (read.failure) failed += 1
    if (read.failure === 'throttled') throttled += 1
    const base = factsFromProperties(flow, read.detail, read.failure)

    const inNonSolutionList = nonSolutionIds.has(flow.id.toLowerCase())
    // A flow absent from the non-solution list is only known to be solution-aware when that list is complete.
    const solutionAware = inNonSolutionList ? false : nonSolutionComplete ? true : null
    const solutions = solutionAware === true ? membership.byFlow.get(flow.id.toLowerCase()) ?? null : null
    return { ...base, solutionAware, solutions }
  })
  flows.sort((left, right) => left.displayName.localeCompare(right.displayName, undefined, { sensitivity: 'base' }))

  return {
    flows,
    list: { complete: all.complete, count: listed.length },
    nonSolutionList: { complete: nonSolutionComplete },
    detail: {
      requested: toDetail.length,
      failed,
      throttled,
      skipped: Math.max(0, listed.length - toDetail.length),
    },
    solutions: membership.state,
  }
}

// ---------------------------------------------------------------------------
// Target data policy context
// ---------------------------------------------------------------------------

const KNOWN_SCOPES = new Set(['allenvironments', 'onlyenvironments', 'exceptenvironments'])

export async function collectTargetDlp(
  tenantId: string,
  target: ReadinessEnvironment,
  signal: AbortSignal | undefined
): Promise<TargetDlpContext> {
  const empty: TargetDlpContext = { state: 'unavailable', note: null, policies: [], acp: null, certifiedKeys: new Set() }
  const notes: string[] = []

  let rawPolicies: RawDlpPolicy[]
  try {
    rawPolicies = await fetchDlpPolicies()
  } catch (error) {
    if (signal?.aborted) throw error
    logger.warn('[flow-migration-readiness] Data policies could not be read')
    return { ...empty, note: 'Data policies in the target could not be read.' }
  }

  if (rawPolicies.length >= 100) notes.push('More data policies exist than one request reads.')
  const unrecognized = rawPolicies.filter(
    (policy) => !KNOWN_SCOPES.has(String(policy.environmentType ?? 'AllEnvironments').trim().toLowerCase())
  )
  if (unrecognized.length > 0) notes.push('Some data policies have a scope this page does not evaluate.')

  const normalized = rawPolicies
    .filter((policy) => KNOWN_SCOPES.has(String(policy.environmentType ?? 'AllEnvironments').trim().toLowerCase()))
    .map(normalizePolicy)
    .filter((policy) => policy.name && isEnvironmentInScope(policy, target.id))

  let configReads = normalized
  if (configReads.length > MAX_POLICY_CONFIG_READS) {
    configReads = configReads.slice(0, MAX_POLICY_CONFIG_READS)
    notes.push('More data policies apply to the target than one request reads.')
  }

  const policies: TargetDlpPolicyContext[] = await mapWithConcurrency(configReads, POLICY_CONFIG_CONCURRENCY, async (policy) => {
    try {
      const configurations = await fetchConnectorConfigurations(tenantId, policy.name)
      return { policy, granular: normalizeGranularRules(configurations) }
    } catch (error) {
      if (signal?.aborted) throw error
      notes.push('Action and endpoint rules could not be read for some data policies.')
      return { policy, granular: normalizeGranularRules(null) }
    }
  })

  let acp: TargetDlpContext['acp'] = null
  try {
    const ppToken = await getPowerPlatformTokenForUser()
    acp = await fetchAcpForEnvironment(target.id, ppToken)
  } catch (error) {
    if (signal?.aborted) throw error
    notes.push('Advanced connector policy state in the target could not be read.')
  }

  const certifiedKeys = await fetchCertifiedConnectorKeys().catch(() => new Set<string>())

  return {
    state: notes.length === 0 ? 'complete' : 'partial',
    note: notes.length > 0 ? [...new Set(notes)].join(' ') : null,
    policies,
    acp,
    certifiedKeys,
  }
}

export function toReadinessInfo(environment: ReadinessEnvironment): ReadinessEnvironmentInfo {
  return {
    id: environment.id,
    displayName: environment.displayName,
    hasDataverse: environment.instanceUrl !== null,
    isDefault: isDefaultEnvironmentId(environment.id),
  }
}

/** Reads flows and the target's data policies and composes the readiness response. All reads are GET. */
export async function buildReadinessResponse(
  tenantId: string,
  source: ReadinessEnvironment,
  target: ReadinessEnvironment,
  signal: AbortSignal | undefined
): Promise<FlowMigrationReadinessResponse> {
  const [collected, dlp] = await Promise.all([collectSourceFlows(source, signal), collectTargetDlp(tenantId, target, signal)])
  return composeReadinessResponse({
    tenantPrefix: tenantId,
    now: new Date(),
    source: toReadinessInfo(source),
    target: toReadinessInfo(target),
    flows: collected.flows,
    coverage: {
      list: collected.list,
      nonSolutionList: collected.nonSolutionList,
      detail: collected.detail,
      solutions: collected.solutions,
    },
    dlp,
  })
}
