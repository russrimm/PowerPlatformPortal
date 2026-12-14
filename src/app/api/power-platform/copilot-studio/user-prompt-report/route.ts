import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { fetchODataJson, ODataHttpError, walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import { getBapTokenForUser, getGraphClientForUser } from '@/lib/graphClient'
import { createLogger } from '@/lib/logger'
import {
  accumulatePrompts,
  buildPromptSummary,
  createPromptAccumulation,
  materialiseRows,
  settlePromptBatches,
  type EnvPromptStatus,
  type PromptBucket,
  type RawPromptTranscript,
  type UserPromptRow,
} from '@/lib/power-platform/agentUserPrompts'
import { logSensitiveActionSuccess } from '@/lib/securityAudit'
import { normalizeDataverseUrl } from '@/lib/validators'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const log = createLogger('[User Prompt Report]')

// Prompt text and user identities must never be stored by a shared cache.
const NO_STORE = { 'Cache-Control': 'private, no-store' }

// ── Constants ─────────────────────────────────────────────────────────────────

// Transcript `content` blobs are large, so request small pages.
const PAGE_SIZE = 500
const MAX_TRANSCRIPTS_PER_ENV = 20_000
// Page bounds; the transcript cap normally stops the scan first.
const MAX_PAGES_PER_ENV = 200
const MAX_AGENT_NAME_PAGES = 50
const FETCH_TIMEOUT_MS = 45_000
const DEFAULT_WINDOW_DAYS = 30
const GRAPH_GETBYIDS_CHUNK = 1000

const QuerySchema = z.object({
  windowDays: z.coerce.number().int().min(1).max(180).default(DEFAULT_WINDOW_DAYS),
  environmentId: z.string().trim().min(1).max(200).optional(),
  includeTestSessions: z.enum(['true', 'false']).default('false'),
  includeRows: z.enum(['true', 'false']).default('true'),
  maxRows: z.coerce.number().int().min(0).max(50_000).default(20_000),
})

interface EnvTarget {
  environmentId: string
  displayName: string
  instanceUrl: string
}

interface BapEnvironment {
  name: string
  properties?: {
    displayName?: string
    databaseType?: string
    provisioningState?: string
    linkedEnvironmentMetadata?: { instanceUrl?: string }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const ctrl = new AbortController()
  const id = setTimeout(() => ctrl.abort(), ms)
  return { signal: ctrl.signal, clear: () => clearTimeout(id) }
}

function dataverseHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
    Prefer: `odata.maxpagesize=${PAGE_SIZE}`,
  }
}

/**
 * Lists Dataverse-backed environments the signed-in admin can see.
 *
 * Mirrors `Get-PowerPlatformEnvironment` from the reference script: only
 * CommonDataService environments that finished provisioning are scanned, and
 * the built-in "Microsoft 365" environment is skipped.
 */
async function fetchEnvironments(): Promise<EnvTarget[]> {
  const token = await getBapTokenForUser()
  const url =
    'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments' +
    '?api-version=2021-04-01&$expand=properties.linkedEnvironmentMetadata'

  const { signal, clear } = withTimeout(FETCH_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal })
  } finally {
    clear()
  }

  if (!res.ok) {
    // The body can carry tenant identifiers and request details, so only the status is kept.
    await res.body?.cancel().catch(() => undefined)
    throw Object.assign(new Error(`Environment list HTTP ${res.status}`), { status: res.status })
  }

  const data = (await res.json()) as { value?: BapEnvironment[] }
  const targets: EnvTarget[] = []
  for (const e of data.value ?? []) {
    const p = e.properties
    const instanceUrl = p?.linkedEnvironmentMetadata?.instanceUrl
    if (!p || !instanceUrl) continue
    if (p.databaseType && p.databaseType !== 'CommonDataService') continue
    if (p.provisioningState && p.provisioningState !== 'Succeeded') continue
    if (p.displayName === 'Microsoft 365') continue
    // The URL names the host that receives the delegated Dataverse token.
    const validated = normalizeDataverseUrl(instanceUrl)
    if (!validated) {
      log.warn('Skipped an environment whose instance URL is not a Dataverse host')
      continue
    }
    targets.push({ environmentId: e.name, displayName: p.displayName ?? e.name, instanceUrl: validated })
  }
  return targets
}

async function fetchAgentNames(base: string, headers: HeadersInit): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  try {
    await walkODataPages<{ botid?: string; name?: string; schemaname?: string }>({
      initialUrl: `${base}/api/data/v9.2/bots?$select=botid,name,schemaname`,
      pathPrefix: '/api/data/',
      maxPages: MAX_AGENT_NAME_PAGES,
      collect: false,
      onError: 'partial',
      label: 'copilot-studio-user-prompt-report-bots',
      fetchPage: (url) =>
        fetchODataJson<ODataPage<{ botid?: string; name?: string; schemaname?: string }>>(url, {
          headers,
          timeoutMs: FETCH_TIMEOUT_MS,
        }),
      onPage: (bots) => {
        for (const bot of bots) {
          if (bot.botid) map.set(bot.botid.toLowerCase(), bot.name || bot.schemaname || bot.botid)
        }
      },
    })
  } catch (error) {
    log.warn('Agent name lookup failed; rows fall back to agent IDs', error)
  }
  // Agent names are cosmetic. A denied or failed `bots` read must not fail the
  // report or discard the prompts already counted for this environment.
  return map
}

/**
 * Scans one environment's `conversationtranscripts` and folds message activities
 * carrying an `aadObjectId` into `buckets`.
 *
 * The result reports why a scan is not a complete read: a denied or failed page
 * keeps the prompts already counted but marks the environment as not scanned
 * fully, and a transcript cap marks it truncated. Responses are reduced to an
 * HTTP status; upstream bodies and error text never reach the browser.
 */
async function scanEnvironment(
  env: EnvTarget,
  cutoffIso: string,
  fromDay: string,
  includeTestSessions: boolean,
  buckets: Map<string, PromptBucket>
): Promise<{ status: EnvPromptStatus; agentNames: Map<string, string> }> {
  const emptyAgents = new Map<string, string>()
  const baseStatus = {
    environmentId: env.environmentId,
    environmentName: env.displayName,
    transcriptsScanned: 0,
    promptsFound: 0,
    promptsWithoutEntraId: 0,
    truncated: false,
  }

  let token: string | null
  try {
    token = await getDataverseTokenForUser(env.instanceUrl)
  } catch (err) {
    log.error('Dataverse token acquisition failed for an environment', err)
    return { status: { ...baseStatus, status: 'token_failed' }, agentNames: emptyAgents }
  }

  if (!token) {
    return { status: { ...baseStatus, status: 'token_failed' }, agentNames: emptyAgents }
  }

  const headers = dataverseHeaders(token)
  const base = env.instanceUrl

  const select = [
    'conversationtranscriptid',
    'name',
    'metadata',
    'content',
    'createdon',
    'conversationstarttime',
    '_bot_conversationtranscriptid_value',
  ].join(',')

  // `createdon` is when a row was written, after the last activity of the conversation, so it
  // is the right lower bound for a window of activity days: it never excludes a conversation that
  // began before the cutoff but continued after it. Prompts are then bucketed by their own
  // activity time. Deactivated rows are skipped.
  const initialUrl =
    `${base}/api/data/v9.2/conversationtranscripts` +
    `?$select=${select}` +
    `&$filter=${encodeURIComponent(`createdon ge ${cutoffIso} and statecode eq 0`)}` +
    `&$orderby=${encodeURIComponent('createdon desc')}`

  let transcriptsScanned = 0
  let promptsFound = 0
  let promptsWithoutEntraId = 0
  const accumulation = createPromptAccumulation()
  const accumulateOptions = {
    environmentId: env.environmentId,
    environmentName: env.displayName,
    environmentInstanceUrl: env.instanceUrl,
    includeTestSessions,
    fromDay,
  }

  // Transcript content blobs are large: stream each page into the accumulator
  // instead of holding every page in memory.
  const walk = await walkODataPages<RawPromptTranscript>({
    initialUrl,
    pathPrefix: '/api/data/',
    maxItems: MAX_TRANSCRIPTS_PER_ENV,
    maxPages: MAX_PAGES_PER_ENV,
    collect: false,
    onError: 'partial',
    label: 'copilot-studio-user-prompt-report',
    fetchPage: (url) => fetchODataJson<ODataPage<RawPromptTranscript>>(url, { headers, timeoutMs: FETCH_TIMEOUT_MS }),
    onPage: (rows) => {
      transcriptsScanned += rows.length
      const added = accumulatePrompts(accumulation, rows, accumulateOptions)
      promptsFound += added.promptsFound
      promptsWithoutEntraId += added.unattributedPrompts
    },
  })

  // Continuation batches wait until every first batch (which says whether the
  // session was a test-pane session) has been read, then join the totals.
  const settled = settlePromptBatches(accumulation, accumulateOptions)
  promptsFound += settled.promptsFound
  promptsWithoutEntraId += settled.unattributedPrompts
  for (const [key, bucket] of accumulation.buckets) buckets.set(key, bucket)

  const agentNames = promptsFound > 0 ? await fetchAgentNames(base, headers) : emptyAgents
  const counts = { ...baseStatus, transcriptsScanned, promptsFound, promptsWithoutEntraId }

  if (walk.error !== undefined) {
    const err = walk.error
    if (err instanceof ODataHttpError) {
      const forbidden = err.status === 401 || err.status === 403
      return {
        status: {
          ...counts,
          // A 404 on the collection means the table does not exist here, not that it has no rows.
          status: forbidden ? 'forbidden' : err.status === 404 ? 'unavailable' : 'error',
          httpStatus: err.status,
        },
        agentNames,
      }
    }
    log.error('Transcript read failed for an environment', err)
    return { status: { ...counts, status: 'error' }, agentNames }
  }

  return { status: { ...counts, status: 'ok', truncated: walk.truncated }, agentNames }
}

interface DirectoryUser {
  displayName: string | null
  userPrincipalName: string | null
}

interface UserLookupResult {
  users: Map<string, DirectoryUser>
  /** True when a directory read failed, so unresolved IDs are not necessarily deleted users. */
  incomplete: boolean
}

/** Resolves Entra object IDs to display name / UPN via `directoryObjects/getByIds`. */
async function resolveUsers(objectIds: string[]): Promise<UserLookupResult> {
  const users = new Map<string, DirectoryUser>()
  if (objectIds.length === 0) return { users, incomplete: false }

  let graph: Awaited<ReturnType<typeof getGraphClientForUser>>
  try {
    graph = await getGraphClientForUser()
  } catch (err) {
    // Directory lookup is enrichment only; fall back to raw object IDs and say so.
    log.warn('Directory lookup unavailable; users show Entra object IDs', err)
    return { users, incomplete: true }
  }

  let incomplete = false
  for (let i = 0; i < objectIds.length; i += GRAPH_GETBYIDS_CHUNK) {
    const chunk = objectIds.slice(i, i + GRAPH_GETBYIDS_CHUNK)
    try {
      const res = (await graph.api('/directoryObjects/getByIds').post({
        ids: chunk,
        types: ['user'],
      })) as { value?: Array<{ id?: string; displayName?: string; userPrincipalName?: string }> }

      for (const obj of res.value ?? []) {
        if (!obj.id) continue
        users.set(obj.id.toLowerCase(), {
          displayName: obj.displayName ?? null,
          userPrincipalName: obj.userPrincipalName ?? null,
        })
      }
    } catch (err) {
      incomplete = true
      log.warn('Directory lookup failed for a batch of user IDs', err)
    }
  }

  return { users, incomplete }
}

// ── Handler ───────────────────────────────────────────────────────────────────

/**
 * GET /api/power-platform/copilot-studio/user-prompt-report
 *
 * Reports how many prompts each Entra user sent to each Copilot Studio agent,
 * per day, by parsing Bot Framework activities out of the Dataverse
 * `conversationtranscripts` table across Dataverse-backed environments.
 *
 * The signed-in admin needs read access to `conversationtranscript` in every
 * environment scanned. Environments that deny the read, fail, or hit the
 * transcript cap are reported individually in `envSummary` (and `partial`
 * is set) instead of failing the whole report or being dropped silently.
 * Test-pane conversations are excluded unless `includeTestSessions=true`.
 * Dataverse keeps transcripts 30 days by default, so a longer window can
 * legitimately contain empty days.
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const { searchParams } = new URL(request.url)
  const parsed = QuerySchema.safeParse({
    windowDays: searchParams.get('windowDays') ?? undefined,
    environmentId: searchParams.get('environmentId') ?? undefined,
    includeTestSessions: searchParams.get('includeTestSessions') ?? undefined,
    includeRows: searchParams.get('includeRows') ?? undefined,
    maxRows: searchParams.get('maxRows') ?? undefined,
  })

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid query parameters', details: parsed.error.flatten().fieldErrors },
      { status: 400, headers: NO_STORE }
    )
  }

  const { windowDays, environmentId, includeTestSessions, includeRows, maxRows } = parsed.data

  try {
    const cutoffIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
    const fromDay = cutoffIso.slice(0, 10)

    const environments = await fetchEnvironments()
    const environmentList = environments.map((e) => ({
      environmentId: e.environmentId,
      displayName: e.displayName,
    }))
    const targets = environmentId
      ? environments.filter((e) => e.environmentId === environmentId)
      : environments

    // A filter that matches nothing is a bad request, not an empty report.
    if (environmentId && targets.length === 0) {
      return NextResponse.json(
        { error: 'That environment is not a Dataverse-backed environment you can scan.' },
        { status: 404, headers: NO_STORE }
      )
    }

    if (targets.length === 0) {
      return NextResponse.json({
        summary: buildPromptSummary([]),
        rows: [],
        envSummary: [],
        environments: environmentList,
        windowDays,
        cutoff: cutoffIso,
        totalRows: 0,
        returnedRows: 0,
        truncated: false,
        partial: false,
        promptsWithoutEntraId: 0,
        userDirectory: { requested: 0, unresolved: 0, lookupIncomplete: false },
        fetchedAt: new Date().toISOString(),
      }, { headers: NO_STORE })
    }

    const buckets = new Map<string, PromptBucket>()
    const settled = await Promise.allSettled(
      targets.map((env) => scanEnvironment(env, cutoffIso, fromDay, includeTestSessions === 'true', buckets))
    )

    const envSummary: EnvPromptStatus[] = []
    const agentNames = new Map<string, string>()

    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        envSummary.push(result.value.status)
        for (const [id, name] of result.value.agentNames) agentNames.set(id, name)
      } else {
        log.error('Environment scan failed unexpectedly', result.reason)
        envSummary.push({
          environmentId: targets[i].environmentId,
          environmentName: targets[i].displayName,
          status: 'error',
          transcriptsScanned: 0,
          promptsFound: 0,
          promptsWithoutEntraId: 0,
          truncated: false,
        })
      }
    })

    const objectIds = [...new Set([...buckets.values()].map((b) => b.entraObjectId))]
    const { users, incomplete: lookupIncomplete } = await resolveUsers(objectIds)

    const rows: UserPromptRow[] = materialiseRows(buckets, { agentNames, users })
    const summary = buildPromptSummary(rows)
    const returned = includeRows === 'true' ? rows.slice(0, maxRows) : []
    const rowsCapped = includeRows === 'true' && returned.length < rows.length
    const scanTruncated = envSummary.some((e) => e.truncated)
    const promptsWithoutEntraId = envSummary.reduce((total, e) => total + e.promptsWithoutEntraId, 0)

    // The report reads end-user prompt text across every environment, so no
    // result leaves the server unless the record of who ran it is persisted.
    await logSensitiveActionSuccess({
      request,
      requirePersistence: true,
      session,
      operation: 'copilotStudio.userPrompts.report',
      service: 'dataverse',
      targetType: 'conversationtranscript',
      details: {
        resourceType: 'conversationtranscript',
        affectedCount: envSummary.reduce((total, e) => total + e.transcriptsScanned, 0),
        ...(environmentId ? { environmentId } : {}),
      },
    })

    return NextResponse.json({
      summary,
      rows: returned,
      envSummary,
      environments: environmentList,
      windowDays,
      cutoff: cutoffIso,
      totalRows: rows.length,
      returnedRows: returned.length,
      truncated: rowsCapped || scanTruncated,
      // Any environment that was not read completely makes every total a lower bound.
      partial: scanTruncated || envSummary.some((e) => e.status !== 'ok'),
      // User messages that carry no Entra object ID (anonymous users, or channels that do not report one).
      promptsWithoutEntraId,
      userDirectory: {
        requested: objectIds.length,
        unresolved: objectIds.filter((id) => !users.has(id)).length,
        lookupIncomplete,
      },
      fetchedAt: new Date().toISOString(),
    }, { headers: NO_STORE })
  } catch (err) {
    return toClientError(err, {
      fallback: 'Failed to build the user prompt report',
      status: 500,
      logPrefix: 'User Prompt Report',
    })
  }
}
