/**
 * Client-safe types and constants for the read-only Environment telemetry
 * feature. Nothing here may import server-only modules, and nothing returned to
 * the browser may carry an instrumentation key or connection string.
 */

/** Same vocabulary as the tenant drift report's `SourceConfidence`. */
export type SourceConfidence = 'documented' | 'preview' | 'undocumented'

/** Fixed presets only; the client never supplies a raw timespan or KQL. */
export const TIME_RANGES = {
  '24h': { label: 'Last 24 hours', timespan: 'PT24H', kql: '24h', bin: '1h' },
  '7d': { label: 'Last 7 days', timespan: 'P7D', kql: '7d', bin: '6h' },
  '30d': { label: 'Last 30 days', timespan: 'P30D', kql: '30d', bin: '1d' },
} as const

export type TimeRangeId = keyof typeof TIME_RANGES
export const TIME_RANGE_IDS = ['24h', '7d', '30d'] as const satisfies readonly TimeRangeId[]
export const DEFAULT_TIME_RANGE: TimeRangeId = '7d'

/** Telemetry families an environment can export (Power Platform admin center > Data export). */
export type TelemetryProvider = 'dataverse' | 'cloudFlow' | 'copilotStudio'

export const PROVIDER_LABELS: Record<TelemetryProvider, string> = {
  dataverse: 'Dataverse API',
  cloudFlow: 'Cloud flows',
  copilotStudio: 'Copilot Studio agents',
}

/**
 * Where a destination came from. `dataExport` is the configured Data export
 * package; `observed` is inferred from telemetry found in a readable component;
 * `chosen` is an admin's explicit pick held in one request only.
 */
export type DestinationOrigin = 'dataExport' | 'observed' | 'chosen'

export type EnvironmentTelemetryStatus =
  | 'healthy'
  | 'degraded'
  | 'no_data'
  | 'not_configured'
  | 'no_access'
  | 'unavailable'

export interface TelemetryDestination {
  /** ARM resource ID of the Application Insights component. */
  resourceId: string
  name: string
  origin: DestinationOrigin
}

export interface ExportScenarioStatus {
  name: string
  state: string
  /** Reported by the Data export service as a locale string; shown as-is. */
  lastRunOn: string | null
}

export interface TelemetryExport {
  provider: TelemetryProvider | 'other'
  /** Label of the export package for `other` providers. */
  label: string
  scenarios: ExportScenarioStatus[]
}

export interface EnvironmentTelemetryRow {
  environmentId: string
  displayName: string
  sku: string | null
  isManaged: boolean | null
  status: EnvironmentTelemetryStatus
  /** Client-safe explanation for any state that is not plainly healthy. */
  reason: string | null
  destinations: TelemetryDestination[]
  exports: TelemetryExport[]
  /** Providers with telemetry inside the window. */
  providers: TelemetryProvider[]
  operations: number | null
  failed: number | null
  errorRatePct: number | null
  /** Dataverse API p95 only; other providers' durations are not comparable. */
  p95Ms: number | null
  lastSeen: string | null
}

export type SourceStatus = 'ok' | 'consent_required' | 'unavailable' | 'skipped'

export interface DiscoveryDiagnostics {
  /** Which source decided the environment rows. */
  basis: 'dataExport' | 'observed'
  dataExport: { status: SourceStatus; confidence: 'undocumented'; note: string }
  observed: {
    status: SourceStatus
    confidence: 'documented'
    note: string
    componentsScanned: number
    componentsTotal: number
    componentsFailed: number
  } | null
}

export interface OverviewPayload {
  generatedAt: string
  range: TimeRangeId
  environmentsTotal: number
  environmentsLoaded: number
  rows: EnvironmentTelemetryRow[]
  discovery: DiscoveryDiagnostics
}

export interface ComponentOption {
  resourceId: string
  name: string
  resourceGroup: string
  subscriptionId: string
  location: string | null
}

export interface DestinationsPayload {
  components: ComponentOption[]
  truncated: boolean
}

export interface SectionResult<T> {
  status: 'ok' | 'unavailable' | 'skipped'
  rows: T[]
  /** The query hit its row cap, so more rows exist than are shown. */
  truncated: boolean
  note?: string
}

export interface ProviderSummaryRow {
  provider: TelemetryProvider
  operations: number
  failed: number
  errorRatePct: number
  throttled: number
  p50Ms: number | null
  p95Ms: number | null
  p99Ms: number | null
  firstSeen: string | null
  lastSeen: string | null
}

export interface TimelineRow {
  provider: TelemetryProvider
  bin: string
  operations: number
  failed: number
  throttled: number
}

export interface FailingOperationRow {
  provider: TelemetryProvider
  operation: string
  /** Cloud flow ID (lower-case GUID) when this is a flow row keyed by one; the key for the name lookup. */
  flowId: string | null
  operations: number
  failed: number
  failureRatePct: number
  topResultCode: string | null
  firstFailed: string | null
  lastFailed: string | null
}

export interface ExceptionRow {
  problemId: string
  type: string
  source: string
  entityName: string
  count: number
  firstSeen: string | null
  lastSeen: string | null
  /** Truncated and sanitized; can still contain tenant data, so admins only. */
  sampleMessage: string
}

export interface SlowOperationRow {
  kind: 'api' | 'plugin'
  name: string
  calls: number
  failed: number
  p50Ms: number | null
  p95Ms: number | null
  p99Ms: number | null
  maxMs: number | null
}

export interface DrilldownPayload {
  generatedAt: string
  range: TimeRangeId
  environment: { environmentId: string; displayName: string }
  destination: TelemetryDestination
  summary: SectionResult<ProviderSummaryRow>
  timeline: SectionResult<TimelineRow>
  failingOperations: SectionResult<FailingOperationRow>
  exceptions: SectionResult<ExceptionRow>
  slowOperations: SectionResult<SlowOperationRow>
  /** Tables Azure Monitor withheld; a non-empty list means the numbers are incomplete. */
  partialAccess?: { deniedTables: string[] }
}

// ── Flow names ──────────────────────────────────────────────────────────────

/** Most flow IDs resolved to names in one request, so a lookup stays bounded. */
export const MAX_FLOW_NAME_LOOKUPS = 25

export type FlowNameStatus =
  | 'ok'
  /** Power Automate refused this account (not an owner or shared user, and not an administrator). */
  | 'no_access'
  /** No such flow in the environment (deleted, or an ID from elsewhere). */
  | 'not_found'
  | 'consent_required'
  | 'timeout'
  | 'throttled'
  /** Power Automate did not accept the token. */
  | 'rejected'
  | 'unavailable'

export interface FlowNameEntry {
  flowId: string
  name: string | null
  status: FlowNameStatus
}

export interface FlowNamesPayload {
  generatedAt: string
  environmentId: string
  /** `consent_required` and `unavailable` mean no entry could be resolved at all. */
  status: 'ok' | 'consent_required' | 'unavailable'
  /** Client-safe explanation when something could not be resolved (kept under 300 characters). */
  note: string | null
  /** The Power Automate flow service is not a published public API, so the label is conservative. */
  confidence: SourceConfidence
  entries: FlowNameEntry[]
}

// ── Per-agent Application Insights connections ──────────────────────────────

/** Most agents whose own setting is read for one environment. */
export const MAX_AGENT_SETTING_READS = 50

export type AgentConnectionStatus =
  /** The agent reports to a component you can see. */
  | 'connected'
  /** The agent has a setting, but no component you can see matches it. */
  | 'unresolved'
  /** The agent has no Application Insights connection of its own. */
  | 'not_set'
  | 'no_access'
  | 'not_found'
  | 'unavailable'
  /** The setting was not read (consent gap, or the request ran out of time). */
  | 'not_read'

export interface AgentConnectionRow {
  agentId: string
  agentName: string
  status: AgentConnectionStatus
  /** Client-safe explanation for any status other than `connected`. */
  note: string | null
  /** Resource name and ARM ID only; the connection string and key never leave the server. */
  component: { resourceId: string; name: string } | null
}

export type AgentSourceStatus = 'ok' | 'consent_required' | 'no_access' | 'unavailable'

export interface AgentSourceState {
  status: AgentSourceStatus
  confidence: SourceConfidence
  note: string
}

export interface AgentConnectionsPayload {
  generatedAt: string
  environment: { environmentId: string; displayName: string }
  agents: AgentConnectionRow[]
  /** Agents the inventory returned; a lower bound when `truncated` is true, because only the first batch is read. */
  agentsFound: number
  truncated: boolean
  sources: {
    /** Which agents exist in the environment (Power Platform inventory). */
    agents: AgentSourceState
    /** Each agent's own Application Insights setting (undocumented Copilot Studio endpoint). */
    settings: AgentSourceState
    /** Matching a setting to a component you can read (Azure Resource Graph). */
    components: AgentSourceState
  }
}

/** Status thresholds, shown in the UI so "degraded" is never a black box. */
export const DEGRADED_ERROR_RATE_PCT = 5
export const MIN_OPERATIONS_FOR_RATE = 20
