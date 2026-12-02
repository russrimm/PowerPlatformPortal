import 'server-only'

import path from 'path'

import { ADMIN_ACTIVITY_CATEGORY } from '@/lib/adminActivity'
import { readJsonObjectFile, writeJsonFileAtomic } from '@/lib/fileStore'
import { toStoreUnavailable } from '@/lib/storageHealth/unavailable'
import {
  getDriftSnapshotsContainer,
  getDriftSnapshotsContainerReadOnly,
  isCosmosConfigured,
} from '@/lib/cosmos/cosmosClient'
import { queryAuditLogsForScheduledJob } from '@/lib/dal/auditLogs'
import { getTenant } from '@/lib/tenants/registry'
import { logSensitiveAction } from '@/lib/securityAudit'
import {
  DEFAULT_ALERT_CONFIG,
  EMPTY_ALERT_STATE,
  buildAlertPayload,
  evaluateAlerts,
  markNotified,
  normalizeAlertConfig,
  parseWebhookFormat,
  preserveUnreadAlerts,
  restoreNotified,
  selectAlertItems,
  validateWebhookUrl,
  type AlertConfig,
  type AlertDecision,
  type AlertRunSummary,
  type AlertSource,
  type AlertState,
  type AlertStateEntry,
  type AlertWebhookFormat,
} from '@/lib/power-platform/alerts'
import { buildAttentionItems, unavailableTile, type PostureReport } from '@/lib/power-platform/posture'
import {
  loadActivityPosture,
  loadDriftPosture,
  loadReviewPosture,
} from '@/lib/power-platform/posture.server'

const STORE_DIR = path.join(process.cwd(), 'App_Data')
const STORE_PATH = path.join(STORE_DIR, 'power-platform-alerts.json')
const CONFIG_DOC_TYPE = 'ppAlertConfig'
const STATE_DOC_TYPE = 'ppAlertState'
const COSMOS_OP_TIMEOUT_MS = 8_000
const DELIVERY_TIMEOUT_MS = 10_000
const ACTIVITY_PAGE_SIZE = 50
const NOT_EVALUATED = 'Not evaluated by scheduled runs.'

export class AlertStateConflictError extends Error {
  constructor() {
    super('Alert state was changed by another run')
    this.name = 'AlertStateConflictError'
  }
}

function withTimeout<T>(operation: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), COSMOS_OP_TIMEOUT_MS)
    timer.unref?.()
  })
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer))
}

const configDocId = (tenantId: string) => `alert-config|${tenantId}`
const stateDocId = (tenantId: string) => `alert-state|${tenantId}`

// ── Storage (Cosmos, with a local file fallback for development) ─────────────

interface FileStore {
  configs: Record<string, AlertConfig>
  states: Record<string, AlertState>
}

// A missing file is a new installation. An unreadable or corrupt one throws:
// reading it as empty would make saved alert settings look "off" and let the
// next write replace them.
async function readFileStore(): Promise<FileStore> {
  const parsed = (await readJsonObjectFile(STORE_PATH)) as Partial<FileStore>
  return { configs: parsed.configs ?? {}, states: parsed.states ?? {} }
}

async function writeFileStore(store: FileStore): Promise<void> {
  await writeJsonFileAtomic(STORE_PATH, store)
}

function statusCodeOf(error: unknown): number | undefined {
  const code = (error as { code?: number | string } | null)?.code
  return typeof code === 'number' ? code : typeof code === 'string' ? Number(code) || undefined : undefined
}

/**
 * Reads the tenant's alert settings. Throws `StoreUnavailableError` when the
 * store cannot be read, so a page never shows "alerts are off" for an outage.
 * A missing document is the normal first-run state and reads as disabled.
 */
export async function readAlertConfig(tenantId: string): Promise<AlertConfig> {
  try {
    if (!isCosmosConfigured()) {
      return normalizeAlertConfig((await readFileStore()).configs[tenantId])
    }
    const { resource } = await withTimeout(
      getDriftSnapshotsContainerReadOnly().item(configDocId(tenantId), tenantId).read<AlertConfig>(),
      'alert config read',
    )
    return normalizeAlertConfig(resource)
  } catch (error) {
    if (statusCodeOf(error) === 404) return { ...DEFAULT_ALERT_CONFIG }
    console.error('[pp-alerts] config read failed:', error)
    throw toStoreUnavailable('governance-data', error, { target: isCosmosConfigured() ? 'service' : 'file' })
  }
}

/** Reads the tenant's alert settings. Any failure reads as disabled, so scheduled alerts stay inert. */
export async function getAlertConfig(tenantId: string): Promise<AlertConfig> {
  try {
    return await readAlertConfig(tenantId)
  } catch {
    return { ...DEFAULT_ALERT_CONFIG }
  }
}

/** Throws on failure: a silent write failure would leave the admin believing alerts are on. */
export async function saveAlertConfig(tenantId: string, config: AlertConfig): Promise<void> {
  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    store.configs[tenantId] = config
    await writeFileStore(store)
    return
  }
  const container = await withTimeout(getDriftSnapshotsContainer(), 'alert container init')
  await withTimeout(
    container.items.upsert({ ...config, id: configDocId(tenantId), type: CONFIG_DOC_TYPE, tenantId, ttl: -1 }),
    'alert config write',
  )
}

interface StoredState {
  state: AlertState
  etag: string | null
}

export async function readAlertState(tenantId: string): Promise<StoredState> {
  if (!isCosmosConfigured()) {
    const state = (await readFileStore()).states[tenantId]
    return { state: state ?? { ...EMPTY_ALERT_STATE, entries: {} }, etag: null }
  }
  try {
    const { resource } = await withTimeout(
      getDriftSnapshotsContainerReadOnly()
        .item(stateDocId(tenantId), tenantId)
        .read<AlertState & { _etag?: string }>(),
      'alert state read',
    )
    if (!resource) return { state: { ...EMPTY_ALERT_STATE, entries: {} }, etag: null }
    return {
      state: { entries: resource.entries ?? {}, lastRun: resource.lastRun ?? null },
      etag: resource._etag ?? null,
    }
  } catch (error) {
    if (statusCodeOf(error) === 404) return { state: { ...EMPTY_ALERT_STATE, entries: {} }, etag: null }
    throw error
  }
}

/**
 * Writes state with optimistic concurrency so two overlapping runs cannot both
 * claim the same notification. Returns the new etag.
 */
export async function writeAlertState(tenantId: string, state: AlertState, etag: string | null): Promise<string | null> {
  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    store.states[tenantId] = state
    await writeFileStore(store)
    return null
  }

  const container = await withTimeout(getDriftSnapshotsContainer(), 'alert container init')
  const doc = { ...state, id: stateDocId(tenantId), type: STATE_DOC_TYPE, tenantId, ttl: -1 }
  try {
    const response = etag
      ? await withTimeout(
          container.item(doc.id, tenantId).replace(doc, { accessCondition: { type: 'IfMatch', condition: etag } }),
          'alert state write',
        )
      : await withTimeout(container.items.create(doc), 'alert state create')
    return response.etag ?? null
  } catch (error) {
    const status = statusCodeOf(error)
    if (status === 412 || status === 409) throw new AlertStateConflictError()
    throw error
  }
}

// ── Delivery channel ─────────────────────────────────────────────────────────

export type AlertChannel =
  | { configured: false; reason: string }
  | { configured: true; url: URL; host: string; format: AlertWebhookFormat }

/** The destination is deployment configuration. It is never accepted from a request or shown in full. */
export function resolveAlertChannel(env: NodeJS.ProcessEnv = process.env): AlertChannel {
  const raw = env.PORTAL360_ALERT_WEBHOOK_URL?.trim()
  if (!raw) return { configured: false, reason: 'No alert webhook is configured.' }

  const extraHosts = (env.PORTAL360_ALERT_WEBHOOK_ALLOWED_HOSTS ?? '').split(',')
  const check = validateWebhookUrl(raw, extraHosts)
  if (!check.ok) return { configured: false, reason: check.reason }

  return {
    configured: true,
    url: check.url,
    host: check.url.hostname,
    format: parseWebhookFormat(env.PORTAL360_ALERT_WEBHOOK_FORMAT),
  }
}

export function resolvePortalOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    return env.AUTH_URL ? new URL(env.AUTH_URL).origin : null
  } catch {
    return null
  }
}

/** Never throws and never logs the URL, which carries the webhook's secret. */
export async function deliverAlert(
  channel: Extract<AlertChannel, { configured: true }>,
  payload: unknown,
): Promise<{ ok: boolean; status: number | null }> {
  try {
    const response = await fetch(channel.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    })
    if (!response.ok) console.warn(`[pp-alerts] webhook ${channel.host} returned HTTP ${response.status}`)
    return { ok: response.ok, status: response.status }
  } catch (error) {
    console.warn(`[pp-alerts] webhook ${channel.host} request failed:`, error instanceof Error ? error.name : 'error')
    return { ok: false, status: null }
  }
}

// ── Signals and evaluation ───────────────────────────────────────────────────

/**
 * Portal-owned signals only. A scheduled run has no signed-in user and uses no
 * app-only Microsoft tokens, so environment and capacity are not evaluated here.
 */
export async function collectScheduledSignals(tenantId: string): Promise<PostureReport> {
  const [drift, review, activity] = await Promise.all([
    loadDriftPosture(tenantId),
    loadReviewPosture(tenantId),
    loadActivityPosture((start, end) => queryAuditLogsForScheduledJob(tenantId, {
      start, end, category: ADMIN_ACTIVITY_CATEGORY, limit: ACTIVITY_PAGE_SIZE,
    })),
  ])
  return {
    generatedAt: new Date().toISOString(),
    environments: unavailableTile(
      { total: 0, managed: 0, unknownManaged: 0, bySku: {}, unmanagedCritical: 0 }, 'unavailable', NOT_EVALUATED,
    ),
    capacity: unavailableTile({ buckets: [], highestPercent: null, highestLabel: null }, 'unavailable', NOT_EVALUATED),
    drift,
    review,
    activity,
  }
}

function unreadSources(report: PostureReport): Set<AlertSource> {
  const sources = new Set<AlertSource>()
  if (report.drift.status !== 'ok') sources.add('drift')
  if (report.review.status !== 'ok') sources.add('review')
  if (report.activity.status !== 'ok') sources.add('activity')
  return sources
}

export interface AlertPreview {
  decisions: AlertDecision[]
  unreadSources: AlertSource[]
}

/** What a run would raise right now, without notifying or changing state. */
export async function previewAlerts(tenantId: string, config: AlertConfig, now: Date = new Date()): Promise<AlertPreview> {
  const [{ state }, report] = await Promise.all([readAlertState(tenantId), collectScheduledSignals(tenantId)])
  const items = selectAlertItems(buildAttentionItems(report, now), config.minLevel)
  const evaluation = evaluateAlerts(items, state.entries, config.reminderHours, now)
  return { decisions: evaluation.decisions, unreadSources: [...unreadSources(report)] }
}

interface RunOutcome {
  delivered: boolean
  ids: string[]
  result: AlertRunSummary
  /** Entries before this run claimed anything. */
  previous: Record<string, AlertStateEntry>
  claimed: Record<string, AlertStateEntry>
  etag: string | null
}

const OUTCOME_WRITE_ATTEMPTS = 3

/**
 * Records a delivery result. If another run changed the state while the
 * notification was in flight, reload and reapply the outcome instead of dropping
 * it: a failed delivery must always release its claim, or the alert would stay
 * quiet until the reminder interval.
 */
async function recordOutcome(tenantId: string, outcome: RunOutcome): Promise<void> {
  let entries = outcome.claimed
  let etag = outcome.etag

  for (let attempt = 1; attempt <= OUTCOME_WRITE_ATTEMPTS; attempt += 1) {
    const next = outcome.delivered ? entries : restoreNotified(entries, outcome.previous, outcome.ids)
    try {
      await writeAlertState(tenantId, { entries: next, lastRun: outcome.result }, etag)
      return
    } catch (error) {
      if (!(error instanceof AlertStateConflictError) || attempt === OUTCOME_WRITE_ATTEMPTS) throw error
      const latest = await readAlertState(tenantId)
      entries = latest.state.entries
      etag = latest.etag
    }
  }
}

export interface RunAlertsOptions {
  tenantId: string
  trigger: 'scheduled' | 'manual'
  /** Who to attribute the notification to in the audit trail. */
  actorId: string
  now?: Date
}

export async function runAlerts(options: RunAlertsOptions): Promise<AlertRunSummary> {
  const { tenantId, trigger, actorId } = options
  const now = options.now ?? new Date()
  const summary = (partial: Omit<AlertRunSummary, 'at' | 'trigger'>): AlertRunSummary => ({
    at: now.toISOString(), trigger, ...partial,
  })

  // Disabled tenants are an inert no-op, so a shared schedule never notifies for them.
  const config = await getAlertConfig(tenantId)
  if (!config.enabled) return summary({ status: 'skipped', reason: 'disabled', active: 0, notified: 0 })

  const stored = await readAlertState(tenantId)
  const channel = resolveAlertChannel()
  if (!channel.configured) {
    const result = summary({ status: 'skipped', reason: 'channel_not_configured', active: 0, notified: 0 })
    await writeAlertState(tenantId, { ...stored.state, lastRun: result }, stored.etag).catch(() => null)
    return result
  }

  const report = await collectScheduledSignals(tenantId)
  const unread = unreadSources(report)
  if (unread.size === 3) {
    const result = summary({ status: 'skipped', reason: 'signals_unavailable', active: 0, notified: 0 })
    await writeAlertState(tenantId, { ...stored.state, lastRun: result }, stored.etag).catch(() => null)
    return result
  }

  const items = selectAlertItems(buildAttentionItems(report, now), config.minLevel)
  const evaluation = evaluateAlerts(items, stored.state.entries, config.reminderHours, now)
  const entries = preserveUnreadAlerts(evaluation.entries, stored.state.entries, unread)
  const active = evaluation.decisions.length

  if (evaluation.toNotify.length === 0) {
    const result = summary({ status: 'nothing-to-send', active, notified: 0 })
    try {
      await writeAlertState(tenantId, { entries, lastRun: result }, stored.etag)
    } catch (error) {
      if (!(error instanceof AlertStateConflictError)) throw error
    }
    return result
  }

  // Claim the notification before sending, so an overlapping run backs off
  // instead of notifying twice. A failed delivery releases the claim below.
  const ids = evaluation.toNotify.map(decision => decision.item.id)
  const claimed = markNotified(entries, ids, now)
  let etag: string | null
  try {
    etag = await writeAlertState(
      tenantId,
      { entries: claimed, lastRun: summary({ status: 'skipped', reason: 'in_progress', active, notified: 0 }) },
      stored.etag,
    )
  } catch (error) {
    if (error instanceof AlertStateConflictError) {
      return summary({ status: 'skipped', reason: 'concurrent_run', active, notified: 0 })
    }
    throw error
  }

  const tenant = await getTenant(tenantId).catch(() => null)
  const payload = buildAlertPayload(channel.format, {
    kind: 'alert',
    tenantId,
    tenantName: tenant?.displayName ?? null,
    decisions: evaluation.toNotify,
    portalOrigin: resolvePortalOrigin(),
    now,
  })
  const delivery = await deliverAlert(channel, payload)

  const result = delivery.ok
    ? summary({ status: 'sent', active, notified: ids.length, statusCode: delivery.status ?? undefined })
    : summary({ status: 'failed', reason: 'delivery_failed', active, notified: 0, statusCode: delivery.status ?? undefined })
  await recordOutcome(tenantId, {
    delivered: delivery.ok, ids, result, previous: stored.state.entries, claimed, etag,
  }).catch(error => {
    console.error('[pp-alerts] could not record the run result:', error)
  })

  await logSensitiveAction({
    operation: 'powerplatform.alerts.notify',
    service: 'power-platform',
    resultStatus: delivery.ok ? 'success' : 'failure',
    targetType: 'alert_channel',
    tenantId,
    actorId,
    details: {
      affectedCount: ids.length,
      ...(delivery.status ? { statusCode: delivery.status } : {}),
      reason: trigger,
    },
  })

  return result
}

export type TestAlertResult =
  | { ok: true }
  | { ok: false; code: 'channel_not_configured' | 'delivery_failed'; reason: string }

export async function sendTestAlert(tenantId: string, actorId: string, now: Date = new Date()): Promise<TestAlertResult> {
  const channel = resolveAlertChannel()
  if (!channel.configured) return { ok: false, code: 'channel_not_configured', reason: channel.reason }

  const tenant = await getTenant(tenantId).catch(() => null)
  const delivery = await deliverAlert(channel, buildAlertPayload(channel.format, {
    kind: 'test', tenantId, tenantName: tenant?.displayName ?? null, decisions: [], portalOrigin: resolvePortalOrigin(), now,
  }))

  await logSensitiveAction({
    operation: 'powerplatform.alerts.test',
    service: 'power-platform',
    resultStatus: delivery.ok ? 'success' : 'failure',
    targetType: 'alert_channel',
    tenantId,
    actorId,
    details: delivery.status ? { statusCode: delivery.status } : {},
  })

  return delivery.ok
    ? { ok: true }
    : { ok: false, code: 'delivery_failed', reason: 'The destination did not accept the notification.' }
}