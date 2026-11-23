import type { AttentionItem, AttentionLevel } from '@/lib/power-platform/posture'

/**
 * Alert evaluation and notification formatting. Pure and side-effect free: the
 * server module supplies signals, stored state, and the delivery channel.
 *
 * Alerts reuse the home page's attention items, limited to the signals a
 * scheduled run can read without a signed-in user (portal-owned data).
 */

export const ALERT_LEVELS: readonly AttentionLevel[] = ['critical', 'warning', 'info']
export const MIN_REMINDER_HOURS = 1
export const MAX_REMINDER_HOURS = 168
export const DEFAULT_REMINDER_HOURS = 24

export interface AlertConfig {
  enabled: boolean
  /** Lowest severity that notifies. Items below it still appear on the home page. */
  minLevel: AttentionLevel
  reminderHours: number
  updatedAt: string | null
  updatedBy: string | null
}

export const DEFAULT_ALERT_CONFIG: AlertConfig = {
  enabled: false,
  minLevel: 'warning',
  reminderHours: DEFAULT_REMINDER_HOURS,
  updatedAt: null,
  updatedBy: null,
}

export interface AlertStateEntry {
  firstRaisedAt: string
  lastNotifiedAt: string | null
}

export type AlertRunStatus = 'sent' | 'nothing-to-send' | 'skipped' | 'failed'

export interface AlertRunSummary {
  at: string
  trigger: 'scheduled' | 'manual'
  status: AlertRunStatus
  /** Fixed, client-safe token explaining a skipped or failed run. */
  reason?: string
  active: number
  notified: number
  statusCode?: number
}

export interface AlertState {
  entries: Record<string, AlertStateEntry>
  lastRun: AlertRunSummary | null
}

export const EMPTY_ALERT_STATE: AlertState = { entries: {}, lastRun: null }

/**
 * Only items built from counts and fixed text may leave the portal. Items that
 * carry admin-entered names (change freeze windows) or signals a scheduled run
 * cannot read are excluded.
 */
export const ALERTABLE_IDS: ReadonlySet<string> = new Set([
  'drift-high', 'drift-baseline', 'drift-stale',
  'activity-failures', 'activity-overrides',
  'review-pending',
])

const LEVEL_RANK: Record<AttentionLevel, number> = { critical: 0, warning: 1, info: 2 }

export function isAlertLevel(value: unknown): value is AttentionLevel {
  return typeof value === 'string' && (ALERT_LEVELS as readonly string[]).includes(value)
}

/** Coerces stored or submitted settings into valid ones, falling back to defaults. */
export function normalizeAlertConfig(raw: Partial<Record<keyof AlertConfig, unknown>> | null | undefined): AlertConfig {
  const hours = Number(raw?.reminderHours)
  return {
    enabled: raw?.enabled === true,
    minLevel: isAlertLevel(raw?.minLevel) ? raw.minLevel : DEFAULT_ALERT_CONFIG.minLevel,
    reminderHours: Number.isInteger(hours) && hours >= MIN_REMINDER_HOURS && hours <= MAX_REMINDER_HOURS
      ? hours
      : DEFAULT_ALERT_CONFIG.reminderHours,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    updatedBy: typeof raw?.updatedBy === 'string' ? raw.updatedBy : null,
  }
}

export function selectAlertItems(items: readonly AttentionItem[], minLevel: AttentionLevel): AttentionItem[] {
  return items.filter(item => ALERTABLE_IDS.has(item.id) && LEVEL_RANK[item.level] <= LEVEL_RANK[minLevel])
}

export type AlertDecisionKind = 'new' | 'reminder' | 'active'

export interface AlertDecision {
  item: AttentionItem
  kind: AlertDecisionKind
}

export interface AlertEvaluation {
  decisions: AlertDecision[]
  /** Decisions that should be sent now: newly raised or due for a reminder. */
  toNotify: AlertDecision[]
  /** State after this evaluation, before notified times are applied. */
  entries: Record<string, AlertStateEntry>
  /** IDs that were active before and are no longer raised. */
  resolved: string[]
}

export function evaluateAlerts(
  items: readonly AttentionItem[],
  previous: Readonly<Record<string, AlertStateEntry>>,
  reminderHours: number,
  now: Date,
): AlertEvaluation {
  const reminderMs = reminderHours * 3_600_000
  const entries: Record<string, AlertStateEntry> = {}
  const decisions: AlertDecision[] = []

  for (const item of items) {
    const existing = previous[item.id]
    entries[item.id] = existing ?? { firstRaisedAt: now.toISOString(), lastNotifiedAt: null }

    let kind: AlertDecisionKind = 'active'
    if (!existing || existing.lastNotifiedAt === null) {
      kind = 'new'
    } else if (now.getTime() - Date.parse(existing.lastNotifiedAt) >= reminderMs) {
      kind = 'reminder'
    }
    decisions.push({ item, kind })
  }

  return {
    decisions,
    toNotify: decisions.filter(decision => decision.kind !== 'active'),
    entries,
    resolved: Object.keys(previous).filter(id => !(id in entries)),
  }
}

export function markNotified(
  entries: Readonly<Record<string, AlertStateEntry>>,
  ids: readonly string[],
  now: Date,
): Record<string, AlertStateEntry> {
  const next = { ...entries }
  for (const id of ids) {
    if (next[id]) next[id] = { ...next[id], lastNotifiedAt: now.toISOString() }
  }
  return next
}

/** Puts back the notified times from before a failed delivery so it is retried. */
export function restoreNotified(
  entries: Readonly<Record<string, AlertStateEntry>>,
  previous: Readonly<Record<string, AlertStateEntry>>,
  ids: readonly string[],
): Record<string, AlertStateEntry> {
  const next = { ...entries }
  for (const id of ids) {
    if (next[id]) next[id] = { ...next[id], lastNotifiedAt: previous[id]?.lastNotifiedAt ?? null }
  }
  return next
}

// ── Webhook destination ──────────────────────────────────────────────────────

export type AlertWebhookFormat = 'teams' | 'generic'

/** Hosts that commonly receive alerts. Anything else needs an explicit allowlist entry. */
export const DEFAULT_WEBHOOK_HOST_SUFFIXES: readonly string[] = [
  'webhook.office.com',
  'logic.azure.com',
  'powerplatform.com',
  'hooks.slack.com',
]

export type WebhookUrlCheck = { ok: true; url: URL } | { ok: false; reason: string }

function isIpLiteral(hostname: string): boolean {
  return hostname.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)
}

/**
 * The destination comes from deployment configuration, never from a request, but
 * it is still restricted so a mistaken value cannot point the portal at an
 * internal address: HTTPS only, no credentials, no IP literals, and a host that
 * matches the default or configured allowlist.
 */
export function validateWebhookUrl(raw: string, extraSuffixes: readonly string[] = []): WebhookUrlCheck {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return { ok: false, reason: 'The webhook URL is not a valid URL.' }
  }

  if (url.protocol !== 'https:') return { ok: false, reason: 'The webhook URL must use HTTPS.' }
  if (url.username || url.password) return { ok: false, reason: 'The webhook URL must not contain credentials.' }
  if (url.port && url.port !== '443') return { ok: false, reason: 'The webhook URL must use the default HTTPS port.' }

  const hostname = url.hostname.toLowerCase()
  if (isIpLiteral(hostname) || !hostname.includes('.') || hostname === 'localhost') {
    return { ok: false, reason: 'The webhook host must be a public DNS name.' }
  }

  const suffixes = [...DEFAULT_WEBHOOK_HOST_SUFFIXES, ...extraSuffixes]
    .map(suffix => suffix.trim().toLowerCase().replace(/^\.+/, ''))
    .filter(Boolean)
  if (!suffixes.some(suffix => hostname === suffix || hostname.endsWith(`.${suffix}`))) {
    return { ok: false, reason: 'The webhook host is not allowed. Add its domain to the allowed hosts setting.' }
  }

  return { ok: true, url }
}

// ── Notification payloads ────────────────────────────────────────────────────

export interface AlertPayloadInput {
  kind: 'alert' | 'test'
  tenantId: string
  tenantName?: string | null
  decisions: readonly AlertDecision[]
  /** Canonical portal origin, used to build links. Links are omitted when absent. */
  portalOrigin: string | null
  now: Date
}

const LEVEL_LABELS: Record<AttentionLevel, string> = { critical: 'Critical', warning: 'Warning', info: 'Info' }

function titleFor(input: AlertPayloadInput): string {
  return input.kind === 'test'
    ? 'Test notification from the Power Platform portal'
    : 'Power Platform portal alerts'
}

function linkFor(input: AlertPayloadInput, href: string): string | null {
  return input.portalOrigin ? `${input.portalOrigin.replace(/\/+$/, '')}${href}` : null
}

export function buildGenericPayload(input: AlertPayloadInput) {
  const items = input.decisions.map(({ item, kind }) => ({
    id: item.id,
    level: item.level,
    status: kind,
    message: item.message,
    url: linkFor(input, item.href),
  }))
  const lines = items.map(item => `- [${LEVEL_LABELS[item.level as AttentionLevel]}] ${item.message}`)
  const text = input.kind === 'test'
    ? `${titleFor(input)}. Alerts are delivered to this destination.`
    : [titleFor(input), ...lines].join('\n')

  return {
    kind: input.kind,
    title: titleFor(input),
    text,
    tenantId: input.tenantId,
    tenantName: input.tenantName ?? null,
    generatedAt: input.now.toISOString(),
    items,
    url: linkFor(input, '/power-platform/governance/alerts'),
  }
}

/** Adaptive Card envelope accepted by Teams Workflows webhooks. */
export function buildTeamsPayload(input: AlertPayloadInput) {
  const url = linkFor(input, '/power-platform/governance/alerts')
  const body: Array<Record<string, unknown>> = [
    { type: 'TextBlock', text: titleFor(input), weight: 'Bolder', size: 'Medium', wrap: true },
    {
      type: 'TextBlock', isSubtle: true, wrap: true, spacing: 'None',
      text: input.tenantName ? `${input.tenantName} (${input.tenantId})` : input.tenantId,
    },
  ]

  if (input.kind === 'test') {
    body.push({ type: 'TextBlock', wrap: true, text: 'Alerts for this tenant are delivered to this destination.' })
  }
  for (const { item, kind } of input.decisions) {
    const suffix = kind === 'reminder' ? ' (reminder)' : ''
    body.push({ type: 'TextBlock', wrap: true, text: `**${LEVEL_LABELS[item.level]}:** ${item.message}${suffix}` })
  }

  return {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.4',
        body,
        ...(url ? { actions: [{ type: 'Action.OpenUrl', title: 'Open alerts', url }] } : {}),
      },
    }],
  }
}

export function buildAlertPayload(format: AlertWebhookFormat, input: AlertPayloadInput) {
  return format === 'generic' ? buildGenericPayload(input) : buildTeamsPayload(input)
}

export function parseWebhookFormat(value: string | undefined): AlertWebhookFormat {
  return value?.trim().toLowerCase() === 'generic' ? 'generic' : 'teams'
}

export type AlertSource = 'drift' | 'activity' | 'review'

/** The signal an alert is derived from, so a source outage never reads as a resolved alert. */
export function alertSource(id: string): AlertSource | null {
  if (id.startsWith('drift-')) return 'drift'
  if (id.startsWith('activity-')) return 'activity'
  if (id.startsWith('review-')) return 'review'
  return null
}

/**
 * Keeps previously raised alerts whose source could not be read this run. Without
 * this, a transient outage would clear them and re-notify as new on recovery.
 */
export function preserveUnreadAlerts(
  entries: Readonly<Record<string, AlertStateEntry>>,
  previous: Readonly<Record<string, AlertStateEntry>>,
  unreadSources: ReadonlySet<AlertSource>,
): Record<string, AlertStateEntry> {
  const next = { ...entries }
  for (const [id, entry] of Object.entries(previous)) {
    const source = alertSource(id)
    if (source && unreadSources.has(source) && !(id in next)) next[id] = entry
  }
  return next
}
