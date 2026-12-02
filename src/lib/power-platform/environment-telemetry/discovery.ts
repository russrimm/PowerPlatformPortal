import {
  DEGRADED_ERROR_RATE_PCT,
  MIN_OPERATIONS_FOR_RATE,
  type DestinationOrigin,
  type EnvironmentTelemetryRow,
  type ExportScenarioStatus,
  type TelemetryDestination,
  type TelemetryExport,
  type TelemetryProvider,
} from './types'
import {
  asNumber,
  asText,
  isAppInsightsResourceId,
  isGuid,
  normalizeEnvironmentId,
  normalizeHost,
  resourceNameFromId,
  sanitizeMessage,
} from './validation'

/** One Power Platform environment as the BAP admin API reports it. */
export interface EnvironmentRef {
  environmentId: string
  displayName: string
  sku: string | null
  isManaged: boolean | null
  organizationId: string | null
  instanceHost: string | null
}

/**
 * One Power Platform admin center "Data export" package. Server-side only: it
 * can hold the component's instrumentation key, which is never sent to a browser.
 */
export interface DataExportPackage {
  id: string
  provider: TelemetryProvider | 'other'
  label: string
  environments: { environmentId: string; organizationId: string | null }[]
  sink: { resourceId: string | null; name: string; instrumentationKey: string | null }
  scenarios: ExportScenarioStatus[]
}

/** One row of the per-component probe (`kqlOverviewHealth`). */
export interface HealthRow {
  provider: TelemetryProvider
  keyKind: 'host' | 'organizationId' | 'environmentId'
  envKey: string
  operations: number
  failed: number
  p95Ms: number | null
  lastSeen: string | null
}

export type ProbeStatus = 'ok' | 'no_access' | 'unavailable'

export interface ComponentProbe {
  resourceId: string
  name: string
  status: ProbeStatus
  rows: HealthRow[]
  truncated: boolean
  /** Tables Azure Monitor withheld from an otherwise readable component. */
  deniedTables: string[]
}

const PROVIDER_BY_EXPORT: Record<string, TelemetryProvider> = {
  dataverse: 'dataverse',
  'cloud flow': 'cloudFlow',
  'copilot studio': 'copilotStudio',
}

function text(value: unknown): string | null {
  return asText(value)
}

function toNumber(value: unknown): number | null {
  return asNumber(value)
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

const HEALTH_KEY_KINDS = new Set(['host', 'organizationId', 'environmentId'])
const HEALTH_PROVIDERS = new Set<string>(['dataverse', 'cloudFlow', 'copilotStudio'])

/** Reads probe result rows defensively; rows with an unknown provider or key kind are dropped. */
export function parseHealthRows(rows: readonly Record<string, unknown>[]): HealthRow[] {
  return rows.flatMap((row) => {
    const provider = text(row.provider)
    const keyKind = text(row.keyKind)
    const envKey = text(row.envKey)
    if (!provider || !HEALTH_PROVIDERS.has(provider) || !keyKind || !HEALTH_KEY_KINDS.has(keyKind) || !envKey) return []
    return [{
      provider: provider as TelemetryProvider,
      keyKind: keyKind as HealthRow['keyKind'],
      envKey: envKey.toLowerCase(),
      operations: toNumber(row.operations) ?? 0,
      failed: toNumber(row.failed) ?? 0,
      p95Ms: toNumber(row.p95Ms),
      lastSeen: text(row.lastSeen),
    }]
  })
}

/**
 * Reads the Data export connections payload defensively. The endpoint is not a
 * documented Microsoft API, so unknown shapes degrade to "no packages" rather
 * than throwing. Only Application Insights sinks are kept.
 */
export function parseDataExportConnections(payload: unknown): DataExportPackage[] {
  const value = (payload as { value?: unknown } | null)?.value
  if (!Array.isArray(value)) return []

  const packages: DataExportPackage[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const sink = (entry.sink && typeof entry.sink === 'object' ? entry.sink : {}) as Record<string, unknown>
    if (!/appinsight/i.test(`${text(sink.type) ?? ''} ${text(entry.source) ?? ''}`)) continue

    const rawProvider = (text(entry.resourceProvider) ?? '').toLowerCase()
    const sinkId = text(sink.id)
    const key = text(sink.key)
    const resourceName = text(sink.resourceName)
    const environments = Array.isArray(entry.environments)
      ? entry.environments.flatMap((environment) => {
          const record = (environment ?? {}) as Record<string, unknown>
          const environmentId = text(record.environmentId)
          const organizationId = text(record.organizationId)
          return environmentId ? [{ environmentId, organizationId: isGuid(organizationId) ? organizationId.toLowerCase() : null }] : []
        })
      : []
    const scenarios = Array.isArray(entry.status)
      ? entry.status.flatMap((status) => {
          const record = (status ?? {}) as Record<string, unknown>
          const name = text(record.name)
          return name
            ? [{
                name: sanitizeMessage(name, 80),
                state: sanitizeMessage(text(record.state) ?? 'Unknown', 40),
                lastRunOn: text(record.lastRunOn),
              }]
            : []
        })
      : []

    packages.push({
      id: text(entry.id) ?? `${rawProvider}-${packages.length}`,
      provider: PROVIDER_BY_EXPORT[rawProvider] ?? 'other',
      label: sanitizeMessage(text(entry.packageName) ?? rawProvider ?? 'Export', 80) || 'Export',
      environments,
      sink: {
        resourceId: isAppInsightsResourceId(sinkId) ? sinkId : null,
        name: resourceName ?? (isAppInsightsResourceId(sinkId) ? resourceNameFromId(sinkId) : 'Application Insights'),
        instrumentationKey: isGuid(key) ? key.toLowerCase() : null,
      },
      scenarios,
    })
  }
  return packages
}

/** Maps one BAP environment payload to a ref, or null when it has no usable ID. */
export function toEnvironmentRef(raw: unknown): EnvironmentRef | null {
  const env = (raw ?? {}) as {
    name?: unknown
    properties?: {
      displayName?: unknown
      environmentSku?: unknown
      isManaged?: unknown
      governanceConfiguration?: { protectionLevel?: unknown }
      linkedEnvironmentMetadata?: { resourceId?: unknown; instanceUrl?: unknown }
    }
  }
  const environmentId = text(env.name)
  if (!environmentId) return null
  const properties = env.properties ?? {}
  const protection = text(properties.governanceConfiguration?.protectionLevel)
  const organizationId = text(properties.linkedEnvironmentMetadata?.resourceId)
  return {
    environmentId,
    displayName: sanitizeMessage(text(properties.displayName) ?? environmentId, 120),
    sku: text(properties.environmentSku),
    isManaged: typeof properties.isManaged === 'boolean' ? properties.isManaged : protection ? protection !== 'Basic' : null,
    organizationId: isGuid(organizationId) ? organizationId.toLowerCase() : null,
    instanceHost: normalizeHost(properties.linkedEnvironmentMetadata?.instanceUrl),
  }
}

/** Does a Data export environment reference name this environment? */
export function packageTargetsEnvironment(pkg: DataExportPackage, env: EnvironmentRef): boolean {
  const wanted = normalizeEnvironmentId(env.environmentId)
  return pkg.environments.some(
    (target) =>
      normalizeEnvironmentId(target.environmentId) === wanted ||
      (env.organizationId !== null && target.organizationId === env.organizationId),
  )
}

/** Health rows from one probe that belong to one environment. */
export function matchHealthRows(rows: readonly HealthRow[], env: EnvironmentRef): HealthRow[] {
  const wanted = normalizeEnvironmentId(env.environmentId)
  return rows.filter((row) => {
    const key = row.envKey.toLowerCase()
    if (row.keyKind === 'host') return env.instanceHost !== null && key === env.instanceHost
    if (row.keyKind === 'organizationId') return env.organizationId !== null && key === env.organizationId
    return normalizeEnvironmentId(key) === wanted
  })
}

interface Aggregate {
  operations: number
  failed: number
  p95Ms: number | null
  lastSeen: string | null
  providers: TelemetryProvider[]
}

function aggregate(rows: readonly HealthRow[]): Aggregate {
  let operations = 0
  let failed = 0
  let p95Ms: number | null = null
  let lastSeen: string | null = null
  const providers = new Set<TelemetryProvider>()
  for (const row of rows) {
    providers.add(row.provider)
    operations += row.operations
    failed += row.failed
    // Only Dataverse request durations are comparable, so only they feed p95.
    if (row.provider === 'dataverse' && row.p95Ms !== null) p95Ms = Math.max(p95Ms ?? 0, row.p95Ms)
    if (row.lastSeen && (!lastSeen || Date.parse(row.lastSeen) > Date.parse(lastSeen))) lastSeen = row.lastSeen
  }
  return { operations, failed, p95Ms, lastSeen, providers: [...providers].sort() }
}

function exportsFor(packages: readonly DataExportPackage[]): TelemetryExport[] {
  return packages.map((pkg) => ({ provider: pkg.provider, label: pkg.label, scenarios: pkg.scenarios }))
}

function destination(resourceId: string, name: string, origin: DestinationOrigin): TelemetryDestination {
  return { resourceId, name, origin }
}

const EMPTY_METRICS = {
  providers: [] as TelemetryProvider[],
  operations: null,
  failed: null,
  errorRatePct: null,
  p95Ms: null,
  lastSeen: null,
}

function baseRow(env: EnvironmentRef): Pick<EnvironmentTelemetryRow, 'environmentId' | 'displayName' | 'sku' | 'isManaged'> {
  return { environmentId: env.environmentId, displayName: env.displayName, sku: env.sku, isManaged: env.isManaged }
}

function notConnected(exports: readonly TelemetryExport[]): ExportScenarioStatus[] {
  return exports.flatMap((entry) => entry.scenarios.filter((scenario) => !/^connected$/i.test(scenario.state)))
}

/**
 * Builds the health fields from the rows found for an environment. A missing
 * value is never turned into zero or "healthy": no rows is `no_data`, and a
 * rate needs measured operations.
 */
function classify(
  env: EnvironmentRef,
  matched: readonly HealthRow[],
  exports: readonly TelemetryExport[],
  notes: string[],
  destinations: TelemetryDestination[],
  windowLabel: string,
): EnvironmentTelemetryRow {
  const bad = notConnected(exports)
  const summary = aggregate(matched)

  if (!matched.length) {
    return {
      ...baseRow(env), ...EMPTY_METRICS, status: 'no_data', destinations, exports: [...exports],
      reason: [`No telemetry from this environment ${windowLabel}.`, ...notes].join(' '),
    }
  }

  const errorRatePct = summary.operations > 0 ? round2((100 * summary.failed) / summary.operations) : null
  const metrics = {
    providers: summary.providers, operations: summary.operations > 0 ? summary.operations : null,
    failed: summary.operations > 0 ? summary.failed : null, errorRatePct, p95Ms: summary.p95Ms, lastSeen: summary.lastSeen,
  }

  if (summary.operations === 0) {
    return {
      ...baseRow(env), ...metrics, status: 'no_data', destinations, exports: [...exports],
      reason: ['Telemetry was found but no requests, runs, or agent turns were counted.', ...notes].join(' '),
    }
  }
  if (errorRatePct !== null && errorRatePct >= DEGRADED_ERROR_RATE_PCT && summary.operations >= MIN_OPERATIONS_FOR_RATE) {
    return {
      ...baseRow(env), ...metrics, status: 'degraded', destinations, exports: [...exports],
      reason: [`${errorRatePct}% of ${summary.operations.toLocaleString('en-US')} operations failed.`, ...notes].join(' '),
    }
  }
  if (bad.length) {
    return {
      ...baseRow(env), ...metrics, status: 'degraded', destinations, exports: [...exports],
      reason: [`Export scenario "${bad[0].name}" reports ${bad[0].state}.`, ...notes].join(' '),
    }
  }
  return {
    ...baseRow(env), ...metrics, status: 'healthy', destinations, exports: [...exports],
    reason: notes.length ? notes.join(' ') : null,
  }
}

export interface AssembleInput {
  environments: readonly EnvironmentRef[]
  /** Parsed Data export packages, or null when that source was unavailable. */
  packages: readonly DataExportPackage[] | null
  /** Resolved ARM ID for each package ID (null when the component could not be resolved). */
  sinkIds: ReadonlyMap<string, string | null>
  probes: ReadonlyMap<string, ComponentProbe>
  windowLabel: string
  /** Components that were never probed in observed mode (cap reached). */
  unprobedComponents: number
  /** Why the Data export source was not used, shown on observed rows. */
  observedNote: string
}

/** Combines discovery and probe results into one row per environment. */
export function assembleOverviewRows(input: AssembleInput): EnvironmentTelemetryRow[] {
  const { packages } = input
  return input.environments.map((env) => {
    if (packages) return assembleConfigured(env, input, packages)
    return assembleObserved(env, input)
  })
}

function assembleConfigured(
  env: EnvironmentRef,
  input: AssembleInput,
  packages: readonly DataExportPackage[],
): EnvironmentTelemetryRow {
  const targeting = packages.filter((pkg) => packageTargetsEnvironment(pkg, env))
  if (!targeting.length) {
    return {
      ...baseRow(env), ...EMPTY_METRICS, status: 'not_configured', destinations: [], exports: [],
      reason:
        'No Data export package sends this environment to Application Insights. ' +
        'Individual Copilot Studio agents can still have their own Application Insights connection.',
    }
  }

  const exports = exportsFor(targeting)
  const destinations = new Map<string, TelemetryDestination>()
  let unresolved = 0
  for (const pkg of targeting) {
    const resourceId = input.sinkIds.get(pkg.id) ?? null
    if (!resourceId) {
      unresolved += 1
      continue
    }
    destinations.set(resourceId.toLowerCase(), destination(resourceId, pkg.sink.name, 'dataExport'))
  }
  const list = [...destinations.values()]

  const probes = list.map((entry) => input.probes.get(entry.resourceId.toLowerCase()))
  const ok = probes.filter((probe): probe is ComponentProbe => probe?.status === 'ok')
  const denied = probes.filter((probe) => probe?.status === 'no_access').length
  const failed = probes.filter((probe) => !probe || probe.status === 'unavailable').length
  const names = [...new Set(targeting.map((pkg) => pkg.sink.name))].join(', ')

  if (!ok.length) {
    const noAccess = list.length === 0 || denied > 0
    return {
      ...baseRow(env), ...EMPTY_METRICS, status: noAccess ? 'no_access' : 'unavailable', destinations: list, exports,
      reason: noAccess
        ? `Exports to ${names}, which you cannot read. Reader access to the Application Insights resource and its workspace is required.`
        : `Exports to ${names}, but its telemetry could not be queried right now.`,
    }
  }

  const notes: string[] = []
  if (denied) notes.push(`${denied} destination${denied === 1 ? '' : 's'} could not be read with your access.`)
  if (failed) notes.push(`${failed} destination${failed === 1 ? '' : 's'} could not be queried.`)
  if (unresolved) notes.push(`${unresolved} export${unresolved === 1 ? '' : 's'} point at a resource that could not be resolved.`)
  if (ok.some((probe) => probe.truncated)) notes.push('Results were capped, so totals may be incomplete.')
  const withheld = [...new Set(ok.flatMap((probe) => probe.deniedTables))]
  if (withheld.length) notes.push(`Azure Monitor withheld ${withheld.join(', ')}, so totals are incomplete.`)

  const matched = ok.flatMap((probe) => matchHealthRows(probe.rows, env))
  return classify(env, matched, exports, notes, list, input.windowLabel)
}

function assembleObserved(env: EnvironmentRef, input: AssembleInput): EnvironmentTelemetryRow {
  const probes = [...input.probes.values()]
  const ok = probes.filter((probe) => probe.status === 'ok')
  const unreadable = probes.length - ok.length + input.unprobedComponents

  const hits = ok
    .map((probe) => ({ probe, rows: matchHealthRows(probe.rows, env) }))
    .filter((hit) => hit.rows.length > 0)

  if (!hits.length) {
    const checked = `Checked ${ok.length} Application Insights resource${ok.length === 1 ? '' : 's'} you can read` +
      `${unreadable ? ` (${unreadable} could not be checked)` : ''}.`
    return {
      ...baseRow(env), ...EMPTY_METRICS, status: 'not_configured', destinations: [], exports: [],
      reason: `No telemetry from this environment was found. ${checked} It may export to a resource you cannot read, or not at all. ${input.observedNote}`.trim(),
    }
  }

  const destinations = hits.map((hit) => destination(hit.probe.resourceId, hit.probe.name, 'observed'))
  const notes = unreadable ? [`${unreadable} resource${unreadable === 1 ? '' : 's'} could not be checked.`] : []
  const withheld = [...new Set(hits.flatMap((hit) => hit.probe.deniedTables))]
  if (withheld.length) notes.push(`Azure Monitor withheld ${withheld.join(', ')}, so totals are incomplete.`)
  return classify(env, hits.flatMap((hit) => hit.rows), [], notes, destinations, input.windowLabel)
}
