/**
 * Aggregates Copilot Studio user prompt counts per Entra user, per agent, per day.
 *
 * Source of truth is the Dataverse `conversationtranscripts` table. Each row's
 * `content` column holds Bot Framework Activity JSON; every activity of
 * `type === "message"` that carries `from.aadObjectId` is one prompt sent by an
 * authenticated Entra user.
 *
 * This mirrors the reference PowerShell report
 * (https://gist.github.com/joerodgers/224ee9739afdf083400a6825044fbe38), which
 * selects `content,_bot_conversationtranscriptid_value`, walks
 * `@odata.nextLink`, and emits one record per (bot, aadObjectId, timestamp).
 *
 * No React or browser dependencies.
 */

// ── Types ──────────────────────────────────────────────────────────────────

/** Subset of a Bot Framework Activity that this report depends on. */
interface PromptActivity {
  type?: string
  /** ISO 8601 string, epoch seconds, or epoch milliseconds depending on runtime. */
  timestamp?: string | number
  from?: {
    /** Entra (Azure AD) object ID of the signed-in end user, when authenticated. */
    aadObjectId?: string
    role?: string | number
    id?: string
    name?: string
  }
  channelId?: string
  /** The user-authored message text, when present. */
  text?: string
  /**
   * `isDesignMode` is carried by the `ConversationInfo` activity value (and by
   * some runtimes nested under `ConversationInfo`), not by the user messages.
   */
  value?: { isDesignMode?: boolean; ConversationInfo?: { isDesignMode?: boolean } } & Record<string, unknown>
}

/** Raw `conversationtranscripts` row shape required by this report. */
export interface RawPromptTranscript {
  conversationtranscriptid?: string
  /** ConversationId followed by BotId; shared by every batch of one conversation. */
  name?: string | null
  /** JSON carrying `BatchId` for conversations split across several rows. */
  metadata?: string | null
  createdon?: string | null
  conversationstarttime?: string | null
  content?: string | null
  _bot_conversationtranscriptid_value?: string | null
  ['_bot_conversationtranscriptid_value@OData.Community.Display.V1.FormattedValue']?: string
}

/** A single prompt's text, truncated for display and paired with its timestamp. */
export interface PromptSample {
  text: string
  /** ISO 8601 UTC timestamp when available. */
  timestamp: string | null
}

/** One aggregated row: prompts sent by a user to an agent on a single day. */
export interface UserPromptRow {
  environmentId: string
  environmentName: string
  environmentInstanceUrl: string
  agentId: string | null
  agentName: string
  entraObjectId: string
  userDisplayName: string | null
  userPrincipalName: string | null
  /** UTC calendar day, YYYY-MM-DD. */
  day: string
  prompts: number
  /** Up to `MAX_SAMPLE_PROMPTS` actual prompt texts sent in this bucket, newest first. */
  samplePrompts: PromptSample[]
  /** True when `prompts` exceeds the number of captured `samplePrompts`. */
  samplesTruncated: boolean
}

export interface UserPromptSummary {
  totalPrompts: number
  uniqueUsers: number
  uniqueAgents: number
  uniqueEnvironments: number
  uniqueDays: number
  /** Prompts per UTC day, ascending. */
  byDay: Array<{ day: string; prompts: number; users: number }>
  /** Top agents by prompt volume. */
  byAgent: Array<{ key: string; agentId: string | null; prompts: number; users: number }>
  /** Top users by prompt volume. */
  byUser: Array<{
    key: string
    entraObjectId: string
    userPrincipalName: string | null
    prompts: number
    agents: number
  }>
  byEnvironment: Array<{ key: string; environmentId: string; prompts: number; users: number }>
}

export interface EnvPromptStatus {
  environmentId: string
  environmentName: string
  /**
   * `unavailable`: the environment has no conversation transcript table (for example a
   * Dataverse for Teams environment), which is different from a table with no rows.
   */
  status: 'ok' | 'forbidden' | 'error' | 'token_failed' | 'unavailable'
  transcriptsScanned: number
  promptsFound: number
  /** User messages without an Entra object ID, which cannot be attributed to a person. */
  promptsWithoutEntraId: number
  /** More transcripts existed than the scan read; counts are a lower bound. */
  truncated: boolean
  /** Upstream HTTP status for `forbidden` and `error`; never the response body. */
  httpStatus?: number
}

/** Intermediate accumulator value, keyed by `env|agent|user|day`. */
export interface PromptBucket {
  environmentId: string
  environmentName: string
  environmentInstanceUrl: string
  agentId: string | null
  entraObjectId: string
  day: string
  prompts: number
  /** Up to `MAX_SAMPLE_PROMPTS` captured prompt texts, newest first. */
  samplePrompts: PromptSample[]
}

/** Cap on how many prompt texts are retained per (env, agent, user, day) bucket. */
const MAX_SAMPLE_PROMPTS = 25
/** Cap on how long a single captured prompt text can be, to bound memory/response size. */
const MAX_PROMPT_TEXT_LENGTH = 2000

// ── Parsing ────────────────────────────────────────────────────────────────

/**
 * Extracts the activity array from a `conversationtranscript.content` value.
 *
 * Copilot Studio writes three shapes depending on schema version: a bare array,
 * `{ activities: [...] }`, or a double-encoded `{ text: "<json>" }`.
 */
export function parsePromptActivities(content: string | null | undefined): PromptActivity[] {
  if (!content) return []
  try {
    const parsed: unknown = JSON.parse(content)
    if (Array.isArray(parsed)) return parsed as PromptActivity[]

    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj.activities)) return obj.activities as PromptActivity[]

    if (typeof obj.text === 'string') {
      try {
        const inner = JSON.parse(obj.text) as Record<string, unknown>
        if (Array.isArray(inner.activities)) return inner.activities as PromptActivity[]
      } catch {
        // `text` was not itself JSON
      }
    }
    return []
  } catch {
    return []
  }
}

/**
 * Normalizes an activity timestamp to a UTC calendar day (YYYY-MM-DD).
 *
 * The reference script treats the value as epoch seconds, but Copilot Studio
 * also emits ISO 8601 strings and epoch milliseconds, so all three are handled.
 * Returns `null` when the value cannot be interpreted, or `fallbackIso` when
 * provided (the transcript's own `createdon`).
 */
export function activityDay(
  timestamp: string | number | undefined,
  fallbackIso?: string | null
): string | null {
  const fromValue = toUtcDay(timestamp)
  if (fromValue) return fromValue
  return toUtcDay(fallbackIso ?? undefined)
}

function toUtcDay(value: string | number | undefined | null): string | null {
  if (value == null || value === '') return null

  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value))) {
    const num = Number(value)
    if (!Number.isFinite(num) || num <= 0) return null
    // Values below ~1e11 are seconds since epoch; above that they are milliseconds.
    const ms = num < 1e11 ? num * 1000 : num
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
  }

  const d = new Date(String(value))
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}

/** Normalizes an activity timestamp to a full UTC ISO 8601 string, or `null`. */
function toUtcIso(value: string | number | undefined | null): string | null {
  if (value == null || value === '') return null

  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value))) {
    const num = Number(value)
    if (!Number.isFinite(num) || num <= 0) return null
    const ms = num < 1e11 ? num * 1000 : num
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }

  const d = new Date(String(value))
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

// ── Aggregation ────────────────────────────────────────────────────────────

export interface AccumulateOptions {
  environmentId: string
  environmentName: string
  environmentInstanceUrl: string
  /** When false, Copilot Studio test-pane conversations (`ConversationInfo` reports `isDesignMode`) are dropped. */
  includeTestSessions?: boolean
  /** Inclusive lower bound (YYYY-MM-DD) applied after timestamp normalization. */
  fromDay?: string | null
}

/**
 * Accumulator for one environment scan.
 *
 * A conversation larger than one transcript row is split into batches that
 * share `name` and differ by `Metadata.BatchId`. Only the first batch carries
 * the `ConversationInfo` activity that says whether the session came from the
 * Copilot Studio test pane, so later batches wait in `pendingBatches` until the
 * scan has read every row and the answer is known.
 */
export interface PromptAccumulation {
  buckets: Map<string, PromptBucket>
  /** Transcript `name` values of conversations identified as test-pane sessions. */
  testConversations: Set<string>
  /** Prompts from continuation batches, keyed by transcript `name`. */
  pendingBatches: Map<string, Map<string, PromptBucket>>
  /** User messages with no Entra object ID (anonymous users, or channels that do not report one). */
  unattributedPrompts: number
  /** The same count for continuation batches, held back with `pendingBatches`. */
  pendingUnattributed: Map<string, number>
}

export function createPromptAccumulation(): PromptAccumulation {
  return {
    buckets: new Map(),
    testConversations: new Set(),
    pendingBatches: new Map(),
    unattributedPrompts: 0,
    pendingUnattributed: new Map(),
  }
}

function isDesignModeActivity(activity: PromptActivity): boolean {
  const value = activity.value
  return value?.isDesignMode === true || value?.ConversationInfo?.isDesignMode === true
}

/** `Metadata.BatchId` of a transcript row; 1 when absent or unreadable. */
function batchNumber(metadata: string | null | undefined): number {
  if (!metadata) return 1
  try {
    const raw = (JSON.parse(metadata) as { BatchId?: unknown } | null)?.BatchId
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN
    return Number.isFinite(value) && value > 0 ? value : 1
  } catch {
    return 1
  }
}

function isAgentRole(role: string | number | undefined): boolean {
  return role === 0 || role === '0' || (typeof role === 'string' && role.toLowerCase() === 'bot')
}

/** Folds one row's user messages into `target`; returns how many prompts it added and how many had no Entra ID. */
function foldActivities(
  target: Map<string, PromptBucket>,
  row: RawPromptTranscript,
  activities: PromptActivity[],
  options: AccumulateOptions
): { promptsFound: number; unattributed: number } {
  const { environmentId, environmentName, environmentInstanceUrl, fromDay } = options
  const agentId = row._bot_conversationtranscriptid_value ?? null
  const fallback = row.conversationstarttime ?? row.createdon ?? null
  let promptsFound = 0
  let unattributed = 0

  for (const activity of activities) {
    if (activity.type !== 'message') continue
    // Role 0 is the agent; only user-authored messages are prompts.
    if (isAgentRole(activity.from?.role)) continue

    const day = activityDay(activity.timestamp, fallback)
    if (!day) continue
    if (fromDay && day < fromDay) continue

    const entraObjectId = activity.from?.aadObjectId
    if (!entraObjectId) {
      // Anonymous or unauthenticated users cannot be attributed, but the report still says how many there were.
      if (typeof activity.text === 'string' && activity.text.trim()) unattributed += 1
      continue
    }
    const text = typeof activity.text === 'string' ? activity.text.trim() : ''
    const sample: PromptSample | null = text
      ? {
          text: text.length > MAX_PROMPT_TEXT_LENGTH ? `${text.slice(0, MAX_PROMPT_TEXT_LENGTH)}…` : text,
          timestamp: toUtcIso(activity.timestamp) ?? toUtcIso(fallback),
        }
      : null

    const key = `${environmentId}|${agentId ?? ''}|${entraObjectId.toLowerCase()}|${day}`
    const existing = target.get(key)
    if (existing) {
      existing.prompts += 1
      if (sample && existing.samplePrompts.length < MAX_SAMPLE_PROMPTS) {
        existing.samplePrompts.push(sample)
      }
    } else {
      target.set(key, {
        environmentId,
        environmentName,
        environmentInstanceUrl,
        agentId,
        entraObjectId: entraObjectId.toLowerCase(),
        day,
        prompts: 1,
        samplePrompts: sample ? [sample] : [],
      })
    }
    promptsFound += 1
  }

  return { promptsFound, unattributed }
}

/** Adds every bucket in `from` to `into`; returns the prompts moved. */
function mergeBuckets(into: Map<string, PromptBucket>, from: Map<string, PromptBucket>): number {
  let moved = 0
  for (const [key, bucket] of from) {
    moved += bucket.prompts
    const existing = into.get(key)
    if (!existing) {
      into.set(key, bucket)
      continue
    }
    existing.prompts += bucket.prompts
    for (const sample of bucket.samplePrompts) {
      if (existing.samplePrompts.length >= MAX_SAMPLE_PROMPTS) break
      existing.samplePrompts.push(sample)
    }
  }
  return moved
}

/**
 * Folds transcript rows into (environment, agent, user, day) prompt counts.
 *
 * Mutates `state` so callers can accumulate across paged fetches without
 * materialising every activity in memory. Call `settlePromptBatches` once the
 * scan has read every row.
 */
export function accumulatePrompts(
  state: PromptAccumulation,
  transcripts: RawPromptTranscript[],
  options: AccumulateOptions
): { promptsFound: number; unattributedPrompts: number } {
  const { includeTestSessions = false } = options
  let promptsFound = 0
  let unattributedPrompts = 0

  for (const row of transcripts) {
    const activities = parsePromptActivities(row.content)
    if (activities.length === 0) continue

    if (!includeTestSessions) {
      const name = row.name ?? null
      if (activities.some(isDesignModeActivity)) {
        if (name) state.testConversations.add(name)
        continue
      }
      if (name && batchNumber(row.metadata) > 1) {
        const pending = state.pendingBatches.get(name) ?? new Map<string, PromptBucket>()
        const folded = foldActivities(pending, row, activities, options)
        state.pendingBatches.set(name, pending)
        state.pendingUnattributed.set(name, (state.pendingUnattributed.get(name) ?? 0) + folded.unattributed)
        continue
      }
    }

    const folded = foldActivities(state.buckets, row, activities, options)
    promptsFound += folded.promptsFound
    unattributedPrompts += folded.unattributed
  }

  state.unattributedPrompts += unattributedPrompts
  return { promptsFound, unattributedPrompts }
}

/**
 * Releases the prompts held back from continuation batches: dropped when their
 * conversation turned out to be a test-pane session, counted otherwise. A
 * conversation whose first batch fell outside the scanned window cannot be
 * classified and is counted.
 */
export function settlePromptBatches(
  state: PromptAccumulation,
  options: Pick<AccumulateOptions, 'includeTestSessions'>
): { promptsFound: number; unattributedPrompts: number } {
  let promptsFound = 0
  let unattributedPrompts = 0
  for (const [name, pending] of state.pendingBatches) {
    if (!options.includeTestSessions && state.testConversations.has(name)) continue
    promptsFound += mergeBuckets(state.buckets, pending)
    unattributedPrompts += state.pendingUnattributed.get(name) ?? 0
  }
  state.pendingBatches.clear()
  state.pendingUnattributed.clear()
  state.unattributedPrompts += unattributedPrompts
  return { promptsFound, unattributedPrompts }
}

export interface MaterialiseOptions {
  /** botid (lowercased) → agent display name. */
  agentNames: Map<string, string>
  /** Entra object ID (lowercased) → directory details. */
  users: Map<string, { displayName: string | null; userPrincipalName: string | null }>
}

/** Converts accumulator buckets into sorted, name-resolved report rows. */
export function materialiseRows(
  buckets: Map<string, PromptBucket>,
  { agentNames, users }: MaterialiseOptions
): UserPromptRow[] {
  const rows: UserPromptRow[] = []

  for (const bucket of buckets.values()) {
    const user = users.get(bucket.entraObjectId)
    rows.push({
      environmentId: bucket.environmentId,
      environmentName: bucket.environmentName,
      environmentInstanceUrl: bucket.environmentInstanceUrl,
      agentId: bucket.agentId,
      agentName:
        (bucket.agentId ? agentNames.get(bucket.agentId.toLowerCase()) : undefined) ??
        (bucket.agentId ? `Unknown agent (${bucket.agentId.slice(0, 8)}…)` : 'Unknown agent'),
      entraObjectId: bucket.entraObjectId,
      userDisplayName: user?.displayName ?? null,
      userPrincipalName: user?.userPrincipalName ?? null,
      day: bucket.day,
      prompts: bucket.prompts,
      samplePrompts: [...bucket.samplePrompts].sort((a, b) =>
        (b.timestamp ?? '').localeCompare(a.timestamp ?? '')
      ),
      samplesTruncated: bucket.prompts > bucket.samplePrompts.length,
    })
  }

  rows.sort(
    (a, b) =>
      b.day.localeCompare(a.day) ||
      b.prompts - a.prompts ||
      a.agentName.localeCompare(b.agentName) ||
      (a.userDisplayName ?? a.entraObjectId).localeCompare(b.userDisplayName ?? b.entraObjectId)
  )

  return rows
}

/** Builds the pre-aggregated summary the client charts render from. */
export function buildPromptSummary(rows: UserPromptRow[]): UserPromptSummary {
  const dayMap = new Map<string, { prompts: number; users: Set<string> }>()
  const agentMap = new Map<string, { agentId: string | null; prompts: number; users: Set<string> }>()
  const userMap = new Map<
    string,
    { entraObjectId: string; userPrincipalName: string | null; prompts: number; agents: Set<string> }
  >()
  const envMap = new Map<string, { environmentId: string; prompts: number; users: Set<string> }>()

  let totalPrompts = 0

  for (const row of rows) {
    totalPrompts += row.prompts

    const day = dayMap.get(row.day) ?? { prompts: 0, users: new Set<string>() }
    day.prompts += row.prompts
    day.users.add(row.entraObjectId)
    dayMap.set(row.day, day)

    const agentKey = row.agentName
    const agent = agentMap.get(agentKey) ?? { agentId: row.agentId, prompts: 0, users: new Set<string>() }
    agent.prompts += row.prompts
    agent.users.add(row.entraObjectId)
    agentMap.set(agentKey, agent)

    const userKey = row.userPrincipalName ?? row.userDisplayName ?? row.entraObjectId
    const user =
      userMap.get(userKey) ??
      {
        entraObjectId: row.entraObjectId,
        userPrincipalName: row.userPrincipalName,
        prompts: 0,
        agents: new Set<string>(),
      }
    user.prompts += row.prompts
    user.agents.add(agentKey)
    userMap.set(userKey, user)

    const envKey = row.environmentName || row.environmentId
    const env = envMap.get(envKey) ?? { environmentId: row.environmentId, prompts: 0, users: new Set<string>() }
    env.prompts += row.prompts
    env.users.add(row.entraObjectId)
    envMap.set(envKey, env)
  }

  return {
    totalPrompts,
    uniqueUsers: new Set(rows.map((r) => r.entraObjectId)).size,
    uniqueAgents: agentMap.size,
    uniqueEnvironments: envMap.size,
    uniqueDays: dayMap.size,
    byDay: [...dayMap.entries()]
      .map(([day, v]) => ({ day, prompts: v.prompts, users: v.users.size }))
      .sort((a, b) => a.day.localeCompare(b.day)),
    byAgent: [...agentMap.entries()]
      .map(([key, v]) => ({ key, agentId: v.agentId, prompts: v.prompts, users: v.users.size }))
      .sort((a, b) => b.prompts - a.prompts),
    byUser: [...userMap.entries()]
      .map(([key, v]) => ({
        key,
        entraObjectId: v.entraObjectId,
        userPrincipalName: v.userPrincipalName,
        prompts: v.prompts,
        agents: v.agents.size,
      }))
      .sort((a, b) => b.prompts - a.prompts),
    byEnvironment: [...envMap.entries()]
      .map(([key, v]) => ({ key, environmentId: v.environmentId, prompts: v.prompts, users: v.users.size }))
      .sort((a, b) => b.prompts - a.prompts),
  }
}
