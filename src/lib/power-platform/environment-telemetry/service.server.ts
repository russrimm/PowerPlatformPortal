import 'server-only'

import type { Session } from 'next-auth'

import { AppInsightsAccessError, toRowObjects } from '@/lib/appInsightsQuery'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  cache5min,
  keyForRefresh,
  readCachedValue,
  scopeCacheKey,
} from '@/lib/cache'
import {
  FANOUT_CONCURRENCY,
  MAX_ENVIRONMENT_FANOUT,
  mapWithConcurrency,
} from '@/lib/power-platform/drift/collectors/shared'

import {
  assembleOverviewRows,
  packageTargetsEnvironment,
  type ComponentProbe,
  type DataExportPackage,
  type EnvironmentRef,
} from './discovery'
import {
  DRILLDOWN_LIMITS,
  kqlDrilldownSummary,
  kqlDrilldownTimeline,
  kqlExceptions,
  kqlFailingOperations,
  kqlSlowOperations,
  type EnvironmentScope,
} from './kql'
import {
  parseExceptions,
  parseFailingOperations,
  parseSlowOperations,
  parseSummary,
  parseTimeline,
} from './parsers'
import {
  assertLogAnalyticsAccessToken,
  fetchDataExportPackages,
  listComponents,
  listEnvironments,
  probeComponent,
  resolveByInstrumentationKey,
  runQuery,
  TelemetrySourceError,
  type DataExportResult,
} from './sources.server'
import {
  TIME_RANGES,
  type DestinationsPayload,
  type DiscoveryDiagnostics,
  type DrilldownPayload,
  type OverviewPayload,
  type SectionResult,
  type TelemetryDestination,
  type TimeRangeId,
} from './types'
import {
  environmentKeys,
  isAppInsightsResourceId,
  normalizeEnvironmentId,
  resourceNameFromId,
} from './validation'

/** Components probed per request when destinations are inferred from telemetry. */
export const MAX_COMPONENT_PROBES = 25
/** Components listed (and offered in the picker) per request. */
export const COMPONENT_LIST_LIMIT = 100
/** Azure Monitor allows five concurrent queries per user; stay under it. */
export const QUERY_CONCURRENCY = Math.min(4, FANOUT_CONCURRENCY)

/** A request the caller can fix; mapped to an HTTP status by the routes. */
export class TelemetryRequestError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message)
    this.name = 'TelemetryRequestError'
  }
}

const OVERVIEW_KEY = 'power-platform:environment-telemetry:overview'

function overviewKey(session: Session | null, range: TimeRangeId): string {
  return scopeCacheKey(OVERVIEW_KEY, session, { range })
}

export async function loadEnvironments(session: Session | null, refresh = false): Promise<EnvironmentRef[]> {
  const key = await keyForRefresh(scopeCacheKey('power-platform:environment-telemetry:environments', session), refresh)
  return cache5min(key, () => listEnvironments())
}

function sameEnvironment(a: string, b: string): boolean {
  return normalizeEnvironmentId(a) === normalizeEnvironmentId(b)
}

/** Environments with a Data export package first, then by name; capped at the shared fan-out ceiling. */
function selectEnvironments(environments: readonly EnvironmentRef[], packages: readonly DataExportPackage[] | null): EnvironmentRef[] {
  const targeted = (env: EnvironmentRef) => packages?.some((pkg) => packageTargetsEnvironment(pkg, env)) ?? false
  return [...environments]
    .sort((a, b) => Number(targeted(b)) - Number(targeted(a)) || a.displayName.localeCompare(b.displayName))
    .slice(0, MAX_ENVIRONMENT_FANOUT)
}

/** Resolves each package's component to an ARM ID; null when it cannot be seen by the signed-in user. */
async function resolveSinks(packages: readonly DataExportPackage[]): Promise<Map<string, string | null>> {
  const sinkIds = new Map<string, string | null>()
  const pending = packages.filter((pkg) => {
    if (pkg.sink.resourceId) {
      sinkIds.set(pkg.id, pkg.sink.resourceId)
      return false
    }
    return true
  })
  const resolved = await mapWithConcurrency(pending, QUERY_CONCURRENCY, async (pkg) => {
    if (!pkg.sink.instrumentationKey) return null
    try {
      return (await resolveByInstrumentationKey(pkg.sink.instrumentationKey))?.resourceId ?? null
    } catch (error) {
      if (isDelegatedAuthRequiredError(error)) throw error
      console.error('[env-telemetry] sink resolution failed:', error)
      return null
    }
  })
  pending.forEach((pkg, index) => sinkIds.set(pkg.id, resolved[index]))
  return sinkIds
}

async function computeOverview(session: Session | null, range: TimeRangeId): Promise<OverviewPayload> {
  const all = await loadEnvironments(session)
  const dataExport: DataExportResult = await fetchDataExportPackages()
  const packages = dataExport.status === 'ok' ? dataExport.packages : null
  const environments = selectEnvironments(all, packages)
  const windowLabel = `in the ${TIME_RANGES[range].label.toLowerCase()}`

  // Fail fast on a consent gap instead of fanning out queries that would all fail.
  await assertLogAnalyticsAccessToken()

  let candidates: { resourceId: string; name: string }[] = []
  let sinkIds = new Map<string, string | null>()
  let observed: DiscoveryDiagnostics['observed'] = null
  let unprobed = 0

  if (packages) {
    const targeting = packages.filter((pkg) => environments.some((env) => packageTargetsEnvironment(pkg, env)))
    sinkIds = await resolveSinks(targeting)
    const unique = new Map<string, { resourceId: string; name: string }>()
    for (const pkg of targeting) {
      const resourceId = sinkIds.get(pkg.id)
      if (resourceId) unique.set(resourceId.toLowerCase(), { resourceId, name: pkg.sink.name })
    }
    candidates = [...unique.values()].slice(0, MAX_COMPONENT_PROBES)
  } else {
    try {
      const listed = await listComponents(COMPONENT_LIST_LIMIT)
      candidates = listed.components.slice(0, MAX_COMPONENT_PROBES).map((c) => ({ resourceId: c.resourceId, name: c.name }))
      unprobed = Math.max(0, listed.components.length - candidates.length) + (listed.truncated ? 1 : 0)
      observed = {
        status: 'ok',
        confidence: 'documented',
        note:
          `Inferred from telemetry found in ${candidates.length} Application Insights resource${candidates.length === 1 ? '' : 's'} ` +
          'you can read. This shows where telemetry arrives, not what is configured.',
        componentsScanned: candidates.length,
        componentsTotal: listed.components.length,
        componentsFailed: 0,
      }
    } catch (error) {
      if (isDelegatedAuthRequiredError(error)) throw error
      if (!(error instanceof TelemetrySourceError)) throw error
      observed = {
        status: 'unavailable', confidence: 'documented', note: error.message,
        componentsScanned: 0, componentsTotal: 0, componentsFailed: 0,
      }
    }
  }

  const probeList = await mapWithConcurrency(candidates, QUERY_CONCURRENCY, (candidate) => probeComponent(candidate, range))
  const probes = new Map<string, ComponentProbe>(probeList.map((probe) => [probe.resourceId.toLowerCase(), probe]))
  if (observed) observed.componentsFailed = probeList.filter((probe) => probe.status !== 'ok').length

  const rows = observed?.status === 'unavailable'
    ? environments.map((env) => ({
        environmentId: env.environmentId, displayName: env.displayName, sku: env.sku, isManaged: env.isManaged,
        status: 'unavailable' as const, reason: observed.note, destinations: [], exports: [], providers: [],
        operations: null, failed: null, errorRatePct: null, p95Ms: null, lastSeen: null,
      }))
    : assembleOverviewRows({ environments, packages, sinkIds, probes, windowLabel, unprobedComponents: unprobed, observedNote: '' })

  return {
    generatedAt: new Date().toISOString(),
    range,
    environmentsTotal: all.length,
    environmentsLoaded: environments.length,
    rows,
    discovery: {
      basis: packages ? 'dataExport' : 'observed',
      dataExport: {
        status: dataExport.status,
        confidence: 'undocumented',
        note: dataExport.status === 'ok'
          ? `Read ${dataExport.packages.length} Data export package${dataExport.packages.length === 1 ? '' : 's'}.`
          : dataExport.note,
      },
      observed,
    },
  }
}

export async function buildOverview(session: Session | null, range: TimeRangeId, refresh = false): Promise<OverviewPayload> {
  const key = await keyForRefresh(overviewKey(session, range), refresh)
  return cache5min(key, () => computeOverview(session, range))
}

export async function listDestinationOptions(): Promise<DestinationsPayload> {
  return listComponents(COMPONENT_LIST_LIMIT)
}

// ── Drilldown ───────────────────────────────────────────────────────────────

export interface DrilldownInput {
  environmentId: string
  range: TimeRangeId
  /** An explicit pick; only honored after validation, and never stored. */
  resourceId?: string
}

async function resolveDestination(
  session: Session | null,
  env: EnvironmentRef,
  input: DrilldownInput,
): Promise<TelemetryDestination> {
  if (input.resourceId) {
    const wanted = input.resourceId.toLowerCase()
    // Keep the original label when the pick is one the overview already discovered.
    const cached = await readCachedValue<OverviewPayload>(overviewKey(session, input.range))
    const known = cached?.rows
      .find((row) => sameEnvironment(row.environmentId, env.environmentId))
      ?.destinations.find((destination) => destination.resourceId.toLowerCase() === wanted)
    return known ?? { resourceId: input.resourceId, name: resourceNameFromId(input.resourceId), origin: 'chosen' }
  }

  const overview = await buildOverview(session, input.range)
  const row = overview.rows.find((candidate) => sameEnvironment(candidate.environmentId, env.environmentId))
  const found = row?.destinations[0]
  if (!found) {
    throw new TelemetryRequestError(409, 'No Application Insights destination was found for this environment. Choose a resource to query.')
  }
  return found
}

async function section<T>(
  denied: Set<string>,
  resourceId: string,
  range: TimeRangeId,
  kql: () => string,
  parse: (rows: Record<string, unknown>[]) => { rows: T[]; truncated: boolean },
): Promise<SectionResult<T>> {
  try {
    const result = await runQuery(resourceId, kql(), range)
    for (const table of result.partialAccess?.deniedTables ?? []) denied.add(table)
    return { status: 'ok', ...parse(toRowObjects(result)) }
  } catch (error) {
    // Access and consent gaps must surface as such, never as an empty section.
    if (isDelegatedAuthRequiredError(error) || error instanceof AppInsightsAccessError) throw error
    console.error('[env-telemetry] drilldown section failed:', error)
    return { status: 'unavailable', rows: [], truncated: false, note: 'This section could not be loaded.' }
  }
}

function capped<T>(rows: T[], limit: number): { rows: T[]; truncated: boolean } {
  return { rows: rows.slice(0, limit), truncated: rows.length > limit }
}

function createLimiter(limit: number) {
  let active = 0
  const waiting: Array<() => void> = []
  const release = () => {
    active -= 1
    waiting.shift()?.()
  }
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const start = () => {
        active += 1
        task().then(resolve, reject).finally(release)
      }
      if (active < limit) start()
      else waiting.push(start)
    })
}

export async function buildDrilldown(session: Session | null, input: DrilldownInput): Promise<DrilldownPayload> {
  if (input.resourceId && !isAppInsightsResourceId(input.resourceId)) {
    throw new TelemetryRequestError(409, 'The chosen resource is not an Application Insights component.')
  }
  const environments = await loadEnvironments(session)
  const env = environments.find((candidate) => sameEnvironment(candidate.environmentId, input.environmentId))
  if (!env) throw new TelemetryRequestError(404, 'Environment not found.')

  const destination = await resolveDestination(session, env, input)
  const scope: EnvironmentScope = {
    environmentKeys: environmentKeys(env.environmentId),
    organizationId: env.organizationId,
    instanceHost: env.instanceHost,
  }
  const { range } = input
  const id = destination.resourceId
  const denied = new Set<string>()

  const noDataverse: SectionResult<never> = {
    status: 'skipped', rows: [], truncated: false, note: 'This environment has no Dataverse database.',
  }
  // Azure Monitor allows five concurrent queries per user, so sections wait for a slot.
  const gate = createLimiter(QUERY_CONCURRENCY)
  const [summary, timeline, failingOperations, exceptions, slowOperations] = await Promise.all([
    gate(() => section(denied, id, range, () => kqlDrilldownSummary(range, scope), (rows) => ({ rows: parseSummary(rows), truncated: false }))),
    gate(() => section(denied, id, range, () => kqlDrilldownTimeline(range, scope), (rows) => capped(parseTimeline(rows), DRILLDOWN_LIMITS.timeline))),
    gate(() => section(denied, id, range, () => kqlFailingOperations(range, scope), (rows) => capped(parseFailingOperations(rows), DRILLDOWN_LIMITS.failingOperations))),
    scope.organizationId
      ? gate(() => section(denied, id, range, () => kqlExceptions(range, scope), (rows) => capped(parseExceptions(rows), DRILLDOWN_LIMITS.exceptions)))
      : Promise.resolve(noDataverse),
    gate(() => section(denied, id, range, () => kqlSlowOperations(range, scope), (rows) => parseSlowOperations(rows))),
  ])

  const sections = [summary, timeline, failingOperations, exceptions, slowOperations]
  if (sections.every((entry) => entry.status === 'unavailable')) {
    throw new TelemetrySourceError('unavailable', 'The destination could not be queried right now.')
  }

  return {
    generatedAt: new Date().toISOString(),
    range,
    environment: { environmentId: env.environmentId, displayName: env.displayName },
    destination,
    summary, timeline, failingOperations, exceptions, slowOperations,
    ...(denied.size ? { partialAccess: { deniedTables: [...denied].sort() } } : {}),
  }
}
