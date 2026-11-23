import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { getBapTokenForUser } from '@/lib/graphClient'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { readCachedValue, scopeCacheKey, writeCachedValue } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { fetchODataJson, walkODataPages, type ODataPage } from '@/lib/dataversePagination'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// ── Constants ─────────────────────────────────────────────────────────────────

// Page size per Web API request — Dataverse caps at 5000 even with $top higher.
const PAGE_SIZE = 5000
// Safety cap to prevent runaway scans on chatty tenants.
const MAX_EVENTS_PER_ENV = 50_000
// Page bound per request chain; the item cap normally stops the walk first.
const MAX_PAGES_PER_FETCH = 100
// Per-env Dataverse request timeout.
const FETCH_TIMEOUT_MS = 25_000
// Default lookback window when ?windowDays is omitted.
const DEFAULT_WINDOW_DAYS = 30

// msdyn_consumptionsource OptionSet (per Power BI dashboard data model).
const CONSUMPTION_SOURCE_LABELS: Record<number, string> = {
  0: 'Power Automate',
  1: 'Power Apps',
  2: 'API',
  3: 'Copilot Studio',
}

// msdyn_processingstatus OptionSet.
const PROCESSING_STATUS_LABELS: Record<number, string> = {
  0: 'Processed',
  1: 'Failed',
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface BapEnv {
  name: string
  properties: {
    displayName: string
    linkedEnvironmentMetadata?: { instanceUrl: string }
  }
}

interface RawAIEvent {
  msdyn_aieventid: string
  _msdyn_aimodelid_value: string | null
  msdyn_creditconsumed: number | null
  msdyn_eventdata: string | null
  msdyn_processingdate: string | null
  msdyn_consumptionsource: number | null
  msdyn_processingstatus: number | null
  msdyn_automationname: string | null
  msdyn_automationlink: string | null
  _createdby_value: string | null
  ['_createdby_value@OData.Community.Display.V1.FormattedValue']?: string
  ['_msdyn_aimodelid_value@OData.Community.Display.V1.FormattedValue']?: string
}

interface RawAIModel {
  msdyn_aimodelid: string
  msdyn_name: string | null
  msdyn_modeltype: number | null
  _msdyn_templateid_value: string | null
}

interface RawAITemplate {
  msdyn_aitemplateid: string
  msdyn_name: string | null
  msdyn_uniquename: string | null
}

export interface NormalisedAIEvent {
  eventId: string
  environmentId: string
  environmentName: string
  processingDate: string | null
  /** Date portion (YYYY-MM-DD) of processingDate, used for time-series rollups. */
  day: string | null
  consumptionSource: number | null
  consumptionSourceLabel: string
  processingStatus: number | null
  statusLabel: string
  isSuccess: boolean
  aiBuilderCredits: number
  copilotCredits: number
  llmModelName: string | null
  modelId: string | null
  modelName: string | null
  modelType: number | null
  templateId: string | null
  templateName: string | null
  templateUniqueName: string | null
  automationName: string | null
  automationLink: string | null
  createdById: string | null
  createdByName: string | null
}

interface EnvFetchResult {
  environmentId: string
  environmentName: string
  events: NormalisedAIEvent[]
  status: 'ok' | 'forbidden' | 'error' | 'token_failed'
  eventsFetched: number
  truncated: boolean
  error?: string
}

interface BucketTotals {
  credits: number
  events: number
}

interface CountedBucket extends BucketTotals {
  key: string
}

export interface AIEventsSummary {
  totalCopilotCredits: number
  totalAIBuilderCredits: number
  totalEvents: number
  successfulEvents: number
  failedEvents: number
  successRatePct: number
  uniqueModels: number
  uniqueLLMModels: number
  uniqueAutomations: number
  uniqueEnvironments: number
  bySource: CountedBucket[]
  byTemplate: CountedBucket[]
  byLLMModel: CountedBucket[]
  byModel: CountedBucket[]
  byAutomation: Array<CountedBucket & { link: string | null }>
  byEnvironment: Array<CountedBucket & { environmentId: string }>
  byDay: Array<{ day: string; credits: number; aiBuilderCredits: number; events: number }>
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function fetchAllEnvironments(): Promise<{
  environments: Array<{ environmentId: string; displayName: string; instanceUrl: string }>
  /** False when the list could not be read, which must not be reported as "no environments". */
  ok: boolean
}> {
  let token: string
  try {
    token = await getBapTokenForUser()
  } catch (error) {
    // A missing session or consent must reach the client as reauth_required
    // rather than an empty environment list.
    if (isDelegatedAuthRequiredError(error)) throw error
    return { environments: [], ok: false }
  }
  try {
    const res = await fetch(
      'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2021-04-01&$expand=properties.linkedEnvironmentMetadata',
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) }
    )
    if (!res.ok) {
      console.warn('[copilot-studio/ai-events] env list HTTP', res.status)
      return { environments: [], ok: false }
    }
    const data = (await res.json()) as { value: BapEnv[] }
    const environments = (data.value ?? [])
      .filter((e) => !!e.properties?.linkedEnvironmentMetadata?.instanceUrl)
      .map((e) => ({
        environmentId: e.name,
        displayName: e.properties.displayName,
        instanceUrl: e.properties.linkedEnvironmentMetadata!.instanceUrl.replace(/\/$/, ''),
      }))
    return { environments, ok: true }
  } catch {
    return { environments: [], ok: false }
  }
}

/**
 * Extracts copilotCredits and llmModelName from the `msdyn_eventdata` JSON.
 * The payload schema varies across templates so we look in a few well-known
 * locations and fall back gracefully.
 */
function parseEventData(raw: string | null): { copilotCredits: number; llmModelName: string | null } {
  if (!raw) return { copilotCredits: 0, llmModelName: null }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return { copilotCredits: 0, llmModelName: null }
  }
  if (!json || typeof json !== 'object') return { copilotCredits: 0, llmModelName: null }
  const obj = json as Record<string, unknown>
  const consumption =
    typeof obj.consumption === 'number'
      ? obj.consumption
      : typeof obj.consumption === 'string'
      ? Number(obj.consumption)
      : typeof obj.copilotCreditConsumption === 'number'
      ? obj.copilotCreditConsumption
      : 0
  const llm =
    (typeof obj.llmModelName === 'string' && obj.llmModelName) ||
    (typeof obj.modelName === 'string' && obj.modelName) ||
    null
  return {
    copilotCredits: Number.isFinite(consumption) ? consumption : 0,
    llmModelName: llm,
  }
}

function buildHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
    Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
  }
}

async function fetchPaged<T>(initialUrl: string, headers: HeadersInit, cap: number): Promise<{ rows: T[]; truncated: boolean }> {
  const walk = await walkODataPages<T>({
    initialUrl,
    pathPrefix: '/api/data/',
    maxItems: cap,
    maxPages: MAX_PAGES_PER_FETCH,
    label: 'copilot-studio-ai-events',
    fetchPage: (url) =>
      fetchODataJson<ODataPage<T>>(url, {
        headers,
        timeoutMs: FETCH_TIMEOUT_MS,
        errorFactory: (status, body) =>
          Object.assign(new Error(`HTTP ${status}: ${body.slice(0, 200)}`), { status }),
      }),
  })
  return { rows: walk.items, truncated: walk.truncated }
}

async function fetchEventsForEnv(
  instanceUrl: string,
  environmentId: string,
  environmentName: string,
  cutoffIso: string
): Promise<EnvFetchResult> {
  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    return { environmentId, environmentName, events: [], status: 'token_failed', eventsFetched: 0, truncated: false }
  }
  const headers = buildHeaders(token)
  const base = instanceUrl.replace(/\/$/, '')

  const eventSelect = [
    'msdyn_aieventid',
    '_msdyn_aimodelid_value',
    'msdyn_creditconsumed',
    'msdyn_eventdata',
    'msdyn_processingdate',
    'msdyn_consumptionsource',
    'msdyn_processingstatus',
    'msdyn_automationname',
    'msdyn_automationlink',
    '_createdby_value',
  ].join(',')

  const eventUrl =
    `${base}/api/data/v9.2/msdyn_aievents` +
    `?$select=${eventSelect}` +
    `&$filter=${encodeURIComponent(`msdyn_processingdate ge ${cutoffIso}`)}` +
    `&$orderby=${encodeURIComponent('msdyn_processingdate desc')}` +
    `&$top=${PAGE_SIZE}`

  let rawEvents: RawAIEvent[]
  let truncated = false
  try {
    const result = await fetchPaged<RawAIEvent>(eventUrl, headers, MAX_EVENTS_PER_ENV)
    rawEvents = result.rows
    truncated = result.truncated
  } catch (err) {
    const status = (err as { status?: number }).status
    console.error('[copilot-studio/ai-events] event fetch failed', { environmentId, error: err })
    return {
      environmentId,
      environmentName,
      events: [],
      status: status === 403 || status === 401 ? 'forbidden' : 'error',
      eventsFetched: 0,
      truncated: false,
      error: 'request failed',
    }
  }

  if (rawEvents.length === 0) {
    return { environmentId, environmentName, events: [], status: 'ok', eventsFetched: 0, truncated: false }
  }

  // Dimension lookups — collect unique IDs from events and resolve in a single shot per table.
  const modelIds = new Set<string>()
  for (const e of rawEvents) {
    if (e._msdyn_aimodelid_value) modelIds.add(e._msdyn_aimodelid_value)
  }

  const modelMap = new Map<string, RawAIModel>()
  if (modelIds.size > 0) {
    // Best-effort — if model fetch fails (e.g. principal lacks read on msdyn_aimodel) we
    // simply leave model metadata blank for those events instead of failing the env.
    try {
      // Use Microsoft.Dynamics.CRM.In to avoid OR-chain length limits.
      const ids = Array.from(modelIds).map((id) => `'${id.replace(/'/g, "''")}'`).join(',')
      const modelUrl =
        `${base}/api/data/v9.2/msdyn_aimodels` +
        `?$select=msdyn_aimodelid,msdyn_name,msdyn_modeltype,_msdyn_templateid_value` +
        `&$filter=${encodeURIComponent(`Microsoft.Dynamics.CRM.In(PropertyName='msdyn_aimodelid',PropertyValues=[${ids}])`)}`
      const { rows } = await fetchPaged<RawAIModel>(modelUrl, headers, modelIds.size + 100)
      for (const m of rows) modelMap.set(m.msdyn_aimodelid, m)
    } catch (err) {
      console.warn(`[copilot-studio/ai-events] model dim fetch failed for ${environmentName}:`, err instanceof Error ? err.message : err)
    }
  }

  const templateIds = new Set<string>()
  for (const m of modelMap.values()) {
    if (m._msdyn_templateid_value) templateIds.add(m._msdyn_templateid_value)
  }

  const templateMap = new Map<string, RawAITemplate>()
  if (templateIds.size > 0) {
    try {
      const ids = Array.from(templateIds).map((id) => `'${id.replace(/'/g, "''")}'`).join(',')
      const tmplUrl =
        `${base}/api/data/v9.2/msdyn_aitemplates` +
        `?$select=msdyn_aitemplateid,msdyn_name,msdyn_uniquename` +
        `&$filter=${encodeURIComponent(`Microsoft.Dynamics.CRM.In(PropertyName='msdyn_aitemplateid',PropertyValues=[${ids}])`)}`
      const { rows } = await fetchPaged<RawAITemplate>(tmplUrl, headers, templateIds.size + 100)
      for (const t of rows) templateMap.set(t.msdyn_aitemplateid, t)
    } catch (err) {
      console.warn(`[copilot-studio/ai-events] template dim fetch failed for ${environmentName}:`, err instanceof Error ? err.message : err)
    }
  }

  const normalized: NormalisedAIEvent[] = rawEvents.map((e) => {
    const { copilotCredits, llmModelName } = parseEventData(e.msdyn_eventdata)
    const model = e._msdyn_aimodelid_value ? modelMap.get(e._msdyn_aimodelid_value) ?? null : null
    const templateId = model?._msdyn_templateid_value ?? null
    const template = templateId ? templateMap.get(templateId) ?? null : null
    const status = e.msdyn_processingstatus
    return {
      eventId: e.msdyn_aieventid,
      environmentId,
      environmentName,
      processingDate: e.msdyn_processingdate ?? null,
      day: e.msdyn_processingdate ? e.msdyn_processingdate.slice(0, 10) : null,
      consumptionSource: e.msdyn_consumptionsource,
      consumptionSourceLabel:
        e.msdyn_consumptionsource != null
          ? CONSUMPTION_SOURCE_LABELS[e.msdyn_consumptionsource] ?? `Unknown (${e.msdyn_consumptionsource})`
          : 'Unknown',
      processingStatus: status,
      statusLabel: status != null ? PROCESSING_STATUS_LABELS[status] ?? `Unknown (${status})` : 'Unknown',
      isSuccess: status === 0,
      aiBuilderCredits: typeof e.msdyn_creditconsumed === 'number' ? e.msdyn_creditconsumed : 0,
      copilotCredits,
      llmModelName,
      modelId: e._msdyn_aimodelid_value,
      modelName:
        model?.msdyn_name ??
        e['_msdyn_aimodelid_value@OData.Community.Display.V1.FormattedValue'] ??
        null,
      modelType: model?.msdyn_modeltype ?? null,
      templateId,
      templateName: template?.msdyn_name ?? null,
      templateUniqueName: template?.msdyn_uniquename ?? null,
      automationName: e.msdyn_automationname,
      automationLink: e.msdyn_automationlink,
      createdById: e._createdby_value,
      createdByName: e['_createdby_value@OData.Community.Display.V1.FormattedValue'] ?? null,
    }
  })

  return {
    environmentId,
    environmentName,
    events: normalized,
    status: 'ok',
    eventsFetched: normalized.length,
    truncated,
  }
}

function bucketise<TKey>(
  events: NormalisedAIEvent[],
  keyFn: (e: NormalisedAIEvent) => TKey | null,
  labelFn: (key: TKey) => string
): CountedBucket[] {
  const map = new Map<string, BucketTotals & { rawKey: TKey }>()
  for (const e of events) {
    const k = keyFn(e)
    if (k == null) continue
    const s = String(k)
    const existing = map.get(s)
    if (existing) {
      existing.credits += e.copilotCredits
      existing.events += 1
    } else {
      map.set(s, { credits: e.copilotCredits, events: 1, rawKey: k })
    }
  }
  return Array.from(map.values())
    .map((v) => ({ key: labelFn(v.rawKey), credits: v.credits, events: v.events }))
    .sort((a, b) => b.credits - a.credits || b.events - a.events)
}

function buildSummary(events: NormalisedAIEvent[]): AIEventsSummary {
  const dayMap = new Map<string, { credits: number; aiBuilderCredits: number; events: number }>()
  const automationMap = new Map<string, { credits: number; events: number; link: string | null }>()
  const envMap = new Map<string, { name: string; credits: number; events: number }>()
  const modelNames = new Set<string>()
  const llmNames = new Set<string>()
  let totalCopilot = 0
  let totalAIB = 0
  let success = 0
  let failed = 0

  for (const e of events) {
    totalCopilot += e.copilotCredits
    totalAIB += e.aiBuilderCredits
    if (e.isSuccess) success += 1
    else if (e.processingStatus != null) failed += 1
    if (e.modelName) modelNames.add(e.modelName)
    if (e.llmModelName) llmNames.add(e.llmModelName)

    if (e.day) {
      const d = dayMap.get(e.day) ?? { credits: 0, aiBuilderCredits: 0, events: 0 }
      d.credits += e.copilotCredits
      d.aiBuilderCredits += e.aiBuilderCredits
      d.events += 1
      dayMap.set(e.day, d)
    }
    if (e.automationName) {
      const a = automationMap.get(e.automationName) ?? { credits: 0, events: 0, link: e.automationLink }
      a.credits += e.copilotCredits
      a.events += 1
      if (!a.link && e.automationLink) a.link = e.automationLink
      automationMap.set(e.automationName, a)
    }
    if (e.environmentId) {
      const env = envMap.get(e.environmentId) ?? { name: e.environmentName, credits: 0, events: 0 }
      env.credits += e.copilotCredits
      env.events += 1
      envMap.set(e.environmentId, env)
    }
  }

  const byAutomation = Array.from(automationMap.entries())
    .map(([name, v]) => ({ key: name, credits: v.credits, events: v.events, link: v.link }))
    .sort((a, b) => b.credits - a.credits || b.events - a.events)
    .slice(0, 50)

  const byEnvironment = Array.from(envMap.entries())
    .map(([environmentId, v]) => ({ environmentId, key: v.name, credits: v.credits, events: v.events }))
    .sort((a, b) => b.credits - a.credits || b.events - a.events)

  const byDay = Array.from(dayMap.entries())
    .map(([day, v]) => ({ day, credits: v.credits, aiBuilderCredits: v.aiBuilderCredits, events: v.events }))
    .sort((a, b) => a.day.localeCompare(b.day))

  const decided = success + failed
  const successRatePct = decided > 0 ? (success / decided) * 100 : 0

  return {
    totalCopilotCredits: totalCopilot,
    totalAIBuilderCredits: totalAIB,
    totalEvents: events.length,
    successfulEvents: success,
    failedEvents: failed,
    successRatePct,
    uniqueModels: modelNames.size,
    uniqueLLMModels: llmNames.size,
    uniqueAutomations: automationMap.size,
    uniqueEnvironments: envMap.size,
    bySource: bucketise(events, (e) => e.consumptionSourceLabel, (k) => k),
    byTemplate: bucketise(events, (e) => e.templateUniqueName ?? e.templateName, (k) => k),
    byLLMModel: bucketise(events, (e) => e.llmModelName, (k) => k),
    byModel: bucketise(events, (e) => e.modelName, (k) => k),
    byAutomation,
    byEnvironment,
    byDay,
  }
}

// ── Handler ───────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(req.url)
  const windowDays = Math.max(
    1,
    Math.min(180, Number(searchParams.get('windowDays') ?? DEFAULT_WINDOW_DAYS) || DEFAULT_WINDOW_DAYS)
  )
  const envFilter = searchParams.get('environmentId')?.trim() || null
  const includeEvents = searchParams.get('includeEvents') !== 'false' // default true
  const maxEventRows = Math.max(0, Math.min(20_000, Number(searchParams.get('maxRows') ?? 10_000) || 10_000))

  const cacheKey = scopeCacheKey(`ai-events:${windowDays}:${envFilter ?? 'all'}`, session)

  try {
    type AiEventsResult = {
      summary: AIEventsSummary
      windowDays: number
      cutoff: string
      totalEvents: number
      envSummary: Array<{
        environmentId: string
        environmentName: string
        status: EnvFetchResult['status']
        eventsFetched: number
        truncated: boolean
        error?: string
      }>
      events: NormalisedAIEvent[]
      partial: boolean
    }

    let result = await readCachedValue<AiEventsResult>(cacheKey)
    if (!result) {
      const cutoffIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000)
        .toISOString()
        .replace(/\.\d{3}Z$/, 'Z')

      const envList = await fetchAllEnvironments()
      if (!envList.ok) {
        // An unreadable environment list must not be cached or shown as zero events.
        return NextResponse.json(
          { error: 'The environment list could not be read. Try again shortly.', code: 'environments_unavailable' },
          { status: 502 }
        )
      }
      const envs = envList.environments
      const targets = envFilter ? envs.filter((e) => e.environmentId === envFilter) : envs

      const settled = await Promise.allSettled(
        targets.map((env) =>
          fetchEventsForEnv(env.instanceUrl, env.environmentId, env.displayName, cutoffIso)
        )
      )

      const envResults: EnvFetchResult[] = settled.map((s, i) =>
        s.status === 'fulfilled'
          ? s.value
          : {
              environmentId: targets[i].environmentId,
              environmentName: targets[i].displayName,
              events: [],
              status: 'error' as const,
              eventsFetched: 0,
              truncated: false,
              error: 'request failed',
            }
      )

      const allEvents = envResults.flatMap((r) => r.events)
      // Any environment that failed, was denied, or hit the row cap makes the totals incomplete.
      const partial = envResults.some((r) => r.status !== 'ok' || r.truncated)
      result = {
        summary: buildSummary(allEvents),
        windowDays,
        cutoff: cutoffIso,
        totalEvents: allEvents.length,
        envSummary: envResults.map((r) => ({
          environmentId: r.environmentId,
          environmentName: r.environmentName,
          status: r.status,
          eventsFetched: r.eventsFetched,
          truncated: r.truncated,
          error: r.error,
        })),
        events: allEvents,
        partial,
      }
      // Incomplete results are never cached, so the next request retries the failed environments.
      if (!partial) await writeCachedValue(cacheKey, result, 300)
    }

    // Cap event rows in the wire response (summary is already pre-aggregated server-side).
    const events = includeEvents ? result.events.slice(0, maxEventRows) : []
    return NextResponse.json({
      summary: result.summary,
      envSummary: result.envSummary,
      partial: result.partial,
      windowDays: result.windowDays,
      cutoff: result.cutoff,
      totalEvents: result.totalEvents,
      returnedEvents: events.length,
      events,
      fetchedAt: new Date().toISOString(),
    })
  } catch (err) {
    console.error('[copilot-studio/ai-events] handler error:', err)
    return toClientError(err, { fallback: "Failed to fetch AI events", status: 500 })
  }
}
