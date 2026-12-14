// Shared taxonomy for Power Apps in the Power Platform inventory (Resource Query).
//
// Four resource types hold apps. Two of them carry a `properties.subType`:
//   microsoft.powerapps/canvasapps       canvas apps
//   microsoft.powerapps/modeldrivenapps  model-driven apps
//   microsoft.powerapps/codeapps         code apps (`byocApp`) and vibe apps (`vibeApp`)
//   microsoft.powerapps/apps             managed apps (`microsoftApp`, built in Copilot managed
//                                        runtime) and App Builder apps (`appBuilderApp`)
// Source: https://learn.microsoft.com/power-platform/admin/inventory-schema
//
// "Managed apps" here are Power Apps built in Copilot managed runtime. They are not Intune
// managed (MAM) apps.

export const POWER_APP_RESOURCE_TYPES = [
  'microsoft.powerapps/canvasapps',
  'microsoft.powerapps/modeldrivenapps',
  'microsoft.powerapps/codeapps',
  'microsoft.powerapps/apps',
] as const

export type PowerAppResourceType = (typeof POWER_APP_RESOURCE_TYPES)[number]

/** Prefix shared by every Power Apps resource type, including ones Microsoft adds later. */
export const POWER_APPS_TYPE_PREFIX = 'microsoft.powerapps/'

export const POWER_APP_KINDS = ['canvas', 'model-driven', 'code', 'managed', 'app-builder', 'other'] as const
export type PowerAppKind = (typeof POWER_APP_KINDS)[number]

/** Kinds that always get a filter chip and a count, even when the tenant has none. */
export const PRIMARY_POWER_APP_KINDS: readonly PowerAppKind[] = ['canvas', 'model-driven', 'code', 'managed', 'app-builder']

export const INVENTORY_SCHEMA_URL = 'https://learn.microsoft.com/power-platform/admin/inventory-schema'
const MANAGED_RUNTIME_URL = 'https://learn.microsoft.com/microsoft-365/admin/manage/apps/'

export interface PowerAppKindInfo {
  kind: PowerAppKind
  label: string
  pluralLabel: string
  /** CSS class from globals.css; badges also carry the text label, so color is never the only cue. */
  badgeClass: string
  description: string
  learnUrl: string
}

export const POWER_APP_KIND_INFO: Readonly<Record<PowerAppKind, PowerAppKindInfo>> = {
  canvas: {
    kind: 'canvas', label: 'Canvas app', pluralLabel: 'Canvas apps', badgeClass: 'portal-badge-canvas',
    description: 'Apps authored in Power Apps Studio with a free-form canvas.',
    learnUrl: INVENTORY_SCHEMA_URL,
  },
  'model-driven': {
    kind: 'model-driven', label: 'Model-driven app', pluralLabel: 'Model-driven apps', badgeClass: 'portal-badge-model',
    description: 'Dataverse apps composed from tables, forms, and views. They have no reported owner.',
    learnUrl: INVENTORY_SCHEMA_URL,
  },
  code: {
    kind: 'code', label: 'Code app', pluralLabel: 'Code apps', badgeClass: 'portal-badge-code',
    description: 'Code-first apps built with the Power Apps client library, including vibe apps.',
    learnUrl: 'https://learn.microsoft.com/power-apps/developer/code-apps/overview',
  },
  managed: {
    kind: 'managed', label: 'Managed app', pluralLabel: 'Managed apps', badgeClass: 'portal-badge-managed',
    description: 'Apps built and run in Microsoft Copilot managed runtime. Not Intune managed (MAM) apps.',
    learnUrl: MANAGED_RUNTIME_URL,
  },
  'app-builder': {
    kind: 'app-builder', label: 'App Builder app', pluralLabel: 'App Builder apps', badgeClass: 'portal-badge-app-builder',
    description: 'Apps created with App Builder in Microsoft 365 Copilot.',
    learnUrl: INVENTORY_SCHEMA_URL,
  },
  other: {
    kind: 'other', label: 'Other app', pluralLabel: 'Other apps', badgeClass: 'portal-badge-neutral',
    description: 'A Power Apps resource type or subtype this portal does not recognize yet, shown under its reported name.',
    learnUrl: INVENTORY_SCHEMA_URL,
  },
}

export interface PowerAppClassification {
  kind: PowerAppKind
  /** Label for the kind, or the raw reported type for `other`. */
  label: string
  /** Subtype refinement, such as "Vibe app" under code apps. Empty when there is none. */
  detail: string
  /** Raw `type` as reported, lowercased and trimmed. Unknown types are never dropped. */
  rawType: string
  /** Raw `properties.subType` as reported, or an empty string. */
  rawSubType: string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Segment after the provider, e.g. `foo` for `microsoft.powerapps/foo`. */
function typeSuffix(rawType: string): string {
  const [, suffix] = rawType.split('/')
  return suffix || rawType
}

/**
 * Classify an inventory app by resource type and subtype. Unknown types and
 * subtypes are reported as `other` with their raw value so they stay visible.
 */
export function classifyPowerApp(resourceType: unknown, subType?: unknown): PowerAppClassification {
  const rawType = text(resourceType).toLowerCase()
  const rawSubType = text(subType)
  const sub = rawSubType.toLowerCase()
  const result = (kind: PowerAppKind, detail = ''): PowerAppClassification => ({
    kind, label: POWER_APP_KIND_INFO[kind].label, detail, rawType, rawSubType,
  })

  switch (rawType) {
    case 'microsoft.powerapps/canvasapps':
      return result('canvas')
    case 'microsoft.powerapps/modeldrivenapps':
      return result('model-driven')
    case 'microsoft.powerapps/codeapps':
      return result('code', sub === 'vibeapp' ? 'Vibe app' : sub === 'byocapp' || !sub ? '' : rawSubType)
    case 'microsoft.powerapps/apps':
      if (sub === 'microsoftapp') return result('managed')
      if (sub === 'appbuilderapp') return result('app-builder')
      return {
        ...result('other', rawSubType),
        label: rawSubType ? `App (${rawSubType})` : 'App (subtype not reported)',
      }
    default:
      return { ...result('other', rawSubType), label: rawType ? typeSuffix(rawType) : 'Unknown app type' }
  }
}

/** Display text for a classification: the kind label, plus the subtype refinement when it adds information. */
export function describePowerAppType(classification: PowerAppClassification): string {
  if (classification.kind === 'other' || !classification.detail) return classification.label
  return `${classification.label} (${classification.detail})`
}

interface AppRowLike {
  type?: unknown
  properties?: { subType?: unknown } | null
  subType?: unknown
}

/** Classify a raw inventory row, reading `properties.subType` or a projected `subType`. */
export function classifyPowerAppRow(row: unknown): PowerAppClassification {
  const candidate = (row && typeof row === 'object' ? row : {}) as AppRowLike
  return classifyPowerApp(candidate.type, candidate.properties?.subType ?? candidate.subType)
}

/** Whether a reported type is a Power Apps resource type, known or not. */
export function isPowerAppsResourceType(resourceType: unknown): boolean {
  return text(resourceType).toLowerCase().startsWith(POWER_APPS_TYPE_PREFIX)
}

export type PowerAppKindCounts = Record<PowerAppKind, number>

export function emptyPowerAppKindCounts(): PowerAppKindCounts {
  return { canvas: 0, 'model-driven': 0, code: 0, managed: 0, 'app-builder': 0, other: 0 }
}

export function powerAppKindTotal(counts: Readonly<Partial<PowerAppKindCounts>>): number {
  return POWER_APP_KINDS.reduce((sum, kind) => sum + (counts[kind] ?? 0), 0)
}

export function countPowerAppsByKind(rows: readonly unknown[]): PowerAppKindCounts {
  const counts = emptyPowerAppKindCounts()
  for (const row of rows) counts[classifyPowerAppRow(row).kind] += 1
  return counts
}

/** Aggregated environment counts used by environment cards, the inventory summary, and tenant reports. */
export interface PowerAppCountSummary {
  canvasApps: number
  modelDrivenApps: number
  codeApps: number
  managedApps: number
  appBuilderApps: number
  otherApps: number
  totalApps: number
}

const SUMMARY_FIELD: Record<PowerAppKind, keyof Omit<PowerAppCountSummary, 'totalApps'>> = {
  canvas: 'canvasApps',
  'model-driven': 'modelDrivenApps',
  code: 'codeApps',
  managed: 'managedApps',
  'app-builder': 'appBuilderApps',
  other: 'otherApps',
}

export function summarizePowerAppKindCounts(counts: Readonly<Partial<PowerAppKindCounts>>): PowerAppCountSummary {
  const summary: PowerAppCountSummary = {
    canvasApps: 0, modelDrivenApps: 0, codeApps: 0, managedApps: 0, appBuilderApps: 0, otherApps: 0, totalApps: 0,
  }
  for (const kind of POWER_APP_KINDS) {
    const value = counts[kind] ?? 0
    summary[SUMMARY_FIELD[kind]] = value
    summary.totalApps += value
  }
  return summary
}

export interface SummaryCountRow {
  type?: unknown
  subType?: unknown
  resourceCount?: unknown
}

/**
 * Add up `summarize count() by type, subType` rows from the inventory API.
 * Rows for non-app types are ignored; unknown Power Apps types count as `other`.
 */
export function summarizePowerAppsFromCountRows(rows: readonly SummaryCountRow[]): PowerAppCountSummary {
  const counts = emptyPowerAppKindCounts()
  for (const row of rows) {
    if (!isPowerAppsResourceType(row.type)) continue
    const count = Number(row.resourceCount)
    if (!Number.isFinite(count) || count < 0) continue
    counts[classifyPowerApp(row.type, row.subType).kind] += count
  }
  return summarizePowerAppKindCounts(counts)
}

/** Primary kinds always appear as filters; App Builder and other kinds appear only when present. */
export function powerAppKindFilterOrder(counts: Readonly<Partial<PowerAppKindCounts>>): PowerAppKind[] {
  return POWER_APP_KINDS.filter(kind => PRIMARY_POWER_APP_KINDS.includes(kind) || (counts[kind] ?? 0) > 0)
}

/** Maps legacy `?filter=` values from older links onto the current kinds. */
export function parsePowerAppKindFilter(value: string | null | undefined): PowerAppKind | 'all' {
  if (!value) return 'all'
  const normalized = value.toLowerCase()
  if ((POWER_APP_KINDS as readonly string[]).includes(normalized)) return normalized as PowerAppKind
  return 'all'
}

/** Kind written onto a row by the apps API (`_kind`), or null for rows from other sources. */
export function taggedPowerAppKind(app: unknown): PowerAppKind | null {
  const tag = (app && typeof app === 'object' ? (app as { _kind?: unknown })._kind : undefined)
  return typeof tag === 'string' && (POWER_APP_KINDS as readonly string[]).includes(tag) ? (tag as PowerAppKind) : null
}

export type PowerAppUnavailableReason = 'rate_limited' | 'access_denied' | 'timeout' | 'upstream_error' | 'invalid_response'

/**
 * Availability of one inventory query. `unavailable` with a zero count means the type could not be read
 * (its total is unknown, never zero); with a non-zero count, only part of it was read.
 */
export interface PowerAppTypeStatus {
  id: 'canvas' | 'model-driven' | 'code' | 'apps' | 'unrecognized' | 'counts'
  resourceType: string
  label: string
  kinds: PowerAppKind[]
  status: 'ok' | 'unavailable'
  /** Rows retrieved for this type. Only a lower bound when `truncated`. */
  count: number
  /** More rows exist than were retrieved because the page cap was reached or a later page failed. */
  truncated: boolean
  reason?: PowerAppUnavailableReason
  retryAfterSeconds?: number
}

const UNAVAILABLE_REASON_TEXT: Record<PowerAppUnavailableReason, string> = {
  rate_limited: 'Power Platform is rate limiting requests',
  access_denied: 'access was denied',
  timeout: 'the request timed out',
  upstream_error: 'the service returned an error',
  invalid_response: 'the service returned an unreadable response',
}

export interface PowerAppCoverageIssue {
  label: string
  kinds: PowerAppKind[]
  /** Unavailable types are unknown, not zero. Truncated types have more rows than were read. */
  state: 'unavailable' | 'truncated'
  reason: string
  /** Rows read before the problem; only meaningful for truncated or partly read types. */
  count: number
}

/** Issues to surface beside a list or total so a missing type is never read as an empty one. */
export function describePowerAppCoverage(typeStatus: readonly PowerAppTypeStatus[] | null | undefined): PowerAppCoverageIssue[] {
  const issues: PowerAppCoverageIssue[] = []
  for (const status of typeStatus ?? []) {
    if (status.status === 'unavailable') {
      issues.push({
        label: status.label, kinds: status.kinds, state: 'unavailable', count: status.count,
        reason: status.reason ? UNAVAILABLE_REASON_TEXT[status.reason] : 'the query failed',
      })
    } else if (status.truncated) {
      issues.push({
        label: status.label, kinds: status.kinds, state: 'truncated', count: status.count,
        reason: 'the page limit was reached',
      })
    }
  }
  return issues
}

/** True when any kind in `kinds` belongs to a type whose query failed, so its count must not render as zero. */
export function isPowerAppKindUnavailable(typeStatus: readonly PowerAppTypeStatus[] | null | undefined, kind: PowerAppKind): boolean {
  return (typeStatus ?? []).some(status => status.status === 'unavailable' && status.count === 0 && status.kinds.includes(kind))
}
