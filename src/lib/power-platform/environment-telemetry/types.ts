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

/** Status thresholds, shown in the UI so "degraded" is never a black box. */
export const DEGRADED_ERROR_RATE_PCT = 5
export const MIN_OPERATIONS_FOR_RATE = 20
