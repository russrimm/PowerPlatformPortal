import { TIME_RANGES, type TimeRangeId } from './types'
import { isEnvironmentId, isGuid, normalizeHost } from './validation'

/**
 * Fixed catalog of KQL templates for the Environment telemetry feature.
 *
 * Rules every template follows:
 *  - Parameters are a closed time-range preset plus a validated environment
 *    scope (GUIDs and a DNS host). Nothing from the browser is spliced in as KQL.
 *  - Only aggregates are projected. No message bodies, tool arguments/results,
 *    free-text user input, user names, or e-mail addresses ever leave the query;
 *    `user_Id`, `customDimensions['user.email']` and similar are never read.
 *  - Every ranked result asks for one row beyond its limit so a cut-off list is
 *    reported instead of presented as complete.
 *
 * Telemetry shapes (see docs/REFERENCE.md for the Learn citations):
 *  - Dataverse export: `requests` (Web API / Organization service), `dependencies`
 *    (`Plugin`, `SDK*`), `exceptions`; `cloud_RoleInstance` is `CDS Data Export`.
 *  - Power Automate export (preview): `requests` are flow runs, `dependencies` are
 *    triggers and actions; `customDimensions.resourceProvider` is `Cloud Flow`.
 *  - Copilot Studio environment-level export (preview): `dependencies` spans, with
 *    `InvokeAgent` as the root of each turn and `customDimensions['env.id']`.
 */

export const DRILLDOWN_LIMITS = {
  timeline: 400,
  failingOperations: 100,
  exceptions: 100,
  slowOperationsPerKind: 25,
  overviewRows: 500,
} as const

export interface EnvironmentScope {
  /** Accepted spellings of the environment ID (see `environmentKeys`); each is a GUID or `Default-<GUID>`. */
  environmentKeys: string[]
  /** Dataverse organization ID; null when the environment has no Dataverse database. */
  organizationId: string | null
  /** Dataverse instance host; null when the environment has no Dataverse database. */
  instanceHost: string | null
}

/** A KQL string literal. Only validated values reach it; JSON escaping is defense in depth. */
function literal(value: string): string {
  return JSON.stringify(value)
}

function rangeOf(range: TimeRangeId) {
  if (!Object.hasOwn(TIME_RANGES, range)) throw new Error('Unsupported time range')
  return TIME_RANGES[range]
}

function checkedScope(scope: EnvironmentScope): EnvironmentScope {
  if (!scope.environmentKeys.length || !scope.environmentKeys.every(isEnvironmentId)) {
    throw new Error('Invalid environment ID')
  }
  if (scope.organizationId !== null && !isGuid(scope.organizationId)) throw new Error('Invalid organization ID')
  if (scope.instanceHost !== null && normalizeHost(scope.instanceHost) !== scope.instanceHost) {
    throw new Error('Invalid instance host')
  }
  return scope
}

function environmentList(scope: EnvironmentScope): string {
  return scope.environmentKeys.map(literal).join(', ')
}

const FAILED = 'tobool(success) == false'
// Web API calls can arrive on `org.api.crmN.dynamics.com`; the instance URL is `org.crmN.dynamics.com`.
const REQUEST_HOST = "replace_string(tolower(tostring(parse_url(url).Host)), '.api.crm', '.crm')"
const GUID_PATTERN = "@'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'"

const IS_INVOKE_AGENT =
  "(tostring(customDimensions['gen_ai.operation.name']) in~ ('invoke_agent', 'InvokeAgent') " +
  "or name =~ 'InvokeAgent' or (type =~ 'GenAI' and target =~ 'GenAI' and data =~ 'invoke_agent'))"

/** Dataverse Web API / Organization service requests, optionally limited to one organization. */
function dataverseRequests(range: TimeRangeId, scope: EnvironmentScope | null): string {
  const lines = [
    'requests',
    `| where timestamp > ago(${rangeOf(range).kql})`,
    "| where cloud_RoleInstance =~ 'CDS Data Export'",
  ]
  if (scope) {
    const conditions: string[] = []
    if (scope.instanceHost) conditions.push(`${REQUEST_HOST} == ${literal(scope.instanceHost)}`)
    if (scope.organizationId) conditions.push(`tostring(customDimensions['organizationId']) =~ ${literal(scope.organizationId)}`)
    lines.push(conditions.length ? `| where ${conditions.join(' or ')}` : '| where false')
  }
  return lines.join('\n')
}

/** Cloud flow runs (the `requests` table). */
function flowRuns(range: TimeRangeId, scope: EnvironmentScope | null): string {
  const lines = [
    'requests',
    `| where timestamp > ago(${rangeOf(range).kql})`,
    "| where tostring(customDimensions['resourceProvider']) =~ 'Cloud Flow'",
    "| where tostring(customDimensions['signalCategory']) =~ 'Cloud flow runs'",
  ]
  if (scope) lines.push(`| where tostring(customDimensions['environmentId']) in~ (${environmentList(scope)})`)
  return lines.join('\n')
}

/** One `InvokeAgent` span per agent turn (the `dependencies` table). */
function agentTurns(range: TimeRangeId, scope: EnvironmentScope | null): string {
  const lines = [
    'dependencies',
    `| where timestamp > ago(${rangeOf(range).kql})`,
    `| where ${IS_INVOKE_AGENT}`,
  ]
  if (scope) lines.push(`| where tostring(customDimensions['env.id']) in~ (${environmentList(scope)})`)
  return lines.join('\n')
}

/**
 * Per-component probe: which environments appear in this component, with enough
 * volume and failure counts to build the health overview from the same query.
 *
 * Dataverse requests identify their organization by URL host; dependencies and
 * exceptions carry `customDimensions.organizationId`. Both keys are returned so
 * the caller can map either to a Power Platform environment.
 */
export function kqlOverviewHealth(range: TimeRangeId): string {
  return `let dvHost = (
${dataverseRequests(range, null)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), p95Ms = percentile(duration, 95), lastSeen = max(timestamp)
    by envKey = ${REQUEST_HOST}
| extend provider = 'dataverse', keyKind = 'host');
let dvOrg = (
union dependencies, exceptions
| where timestamp > ago(${rangeOf(range).kql})
| where cloud_RoleInstance =~ 'CDS Data Export'
| summarize lastSeen = max(timestamp) by envKey = tolower(tostring(customDimensions['organizationId']))
| extend operations = long(0), failed = long(0), p95Ms = real(null), provider = 'dataverse', keyKind = 'organizationId');
let flows = (
${flowRuns(range, null)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), p95Ms = real(null), lastSeen = max(timestamp)
    by envKey = tolower(tostring(customDimensions['environmentId']))
| extend provider = 'cloudFlow', keyKind = 'environmentId');
let agents = (
${agentTurns(range, null)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), p95Ms = real(null), lastSeen = max(timestamp)
    by envKey = tolower(tostring(customDimensions['env.id']))
| extend provider = 'copilotStudio', keyKind = 'environmentId');
union dvHost, dvOrg, flows, agents
| where isnotempty(envKey)
| project provider, keyKind, envKey, operations, failed, p95Ms, lastSeen
| take ${DRILLDOWN_LIMITS.overviewRows + 1}`
}

const PERCENTILES =
  'p50Ms = percentile(duration, 50), p95Ms = percentile(duration, 95), p99Ms = percentile(duration, 99)'

/** Per-provider headline numbers for one environment. */
export function kqlDrilldownSummary(range: TimeRangeId, scope: EnvironmentScope): string {
  const s = checkedScope(scope)
  return `let dataverse = (
${dataverseRequests(range, s)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), throttled = sumif(itemCount, tostring(resultCode) == '429'),
    ${PERCENTILES}, firstSeen = min(timestamp), lastSeen = max(timestamp)
| extend provider = 'dataverse');
let flows = (
${flowRuns(range, s)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), throttled = long(0),
    ${PERCENTILES}, firstSeen = min(timestamp), lastSeen = max(timestamp)
| extend provider = 'cloudFlow');
let agents = (
${agentTurns(range, s)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), throttled = long(0),
    ${PERCENTILES}, firstSeen = min(timestamp), lastSeen = max(timestamp)
| extend provider = 'copilotStudio');
union dataverse, flows, agents
| where operations > 0
| project provider, operations, failed, throttled, p50Ms, p95Ms, p99Ms, firstSeen, lastSeen`
}

/** Volume, failures, and 429 throttling over time, binned for the selected range. */
export function kqlDrilldownTimeline(range: TimeRangeId, scope: EnvironmentScope): string {
  const s = checkedScope(scope)
  const bin = rangeOf(range).bin
  return `let dataverse = (
${dataverseRequests(range, s)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), throttled = sumif(itemCount, tostring(resultCode) == '429') by bin = bin(timestamp, ${bin})
| extend provider = 'dataverse');
let flows = (
${flowRuns(range, s)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), throttled = long(0) by bin = bin(timestamp, ${bin})
| extend provider = 'cloudFlow');
let agents = (
${agentTurns(range, s)}
| summarize operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}), throttled = long(0) by bin = bin(timestamp, ${bin})
| extend provider = 'copilotStudio');
union dataverse, flows, agents
| project provider, bin, operations, failed, throttled
| order by bin asc, provider asc
| take ${DRILLDOWN_LIMITS.timeline + 1}`
}

/**
 * Operations with failures. Dataverse groups by the platform-normalized
 * `operation_Name` (record IDs already masked by the service, and masked again
 * here); flows group by flow ID; agents by agent name.
 */
export function kqlFailingOperations(range: TimeRangeId, scope: EnvironmentScope): string {
  const s = checkedScope(scope)
  const failureColumns = `operations = sum(itemCount), failed = sumif(itemCount, ${FAILED}),
    topResultCode = take_anyif(tostring(resultCode), ${FAILED}),
    firstFailed = minif(timestamp, ${FAILED}), lastFailed = maxif(timestamp, ${FAILED})`
  return `let dataverse = (
${dataverseRequests(range, s)}
| extend operation = replace_regex(tostring(operation_Name), ${GUID_PATTERN}, '{id}')
| summarize ${failureColumns} by operation
| extend provider = 'dataverse');
let flows = (
${flowRuns(range, s)}
| extend operation = coalesce(tostring(customDimensions['resourceId']), tostring(operation_Name), '(unknown flow)')
| summarize ${failureColumns} by operation
| extend provider = 'cloudFlow');
let agents = (
${agentTurns(range, s)}
| extend operation = coalesce(tostring(customDimensions['gen_ai.agent.name']), '(unnamed agent)')
| summarize ${failureColumns} by operation
| extend provider = 'copilotStudio');
union dataverse, flows, agents
| where failed > 0
| extend failureRatePct = round(100.0 * failed / operations, 2)
| project provider, operation, operations, failed, failureRatePct, topResultCode, firstFailed, lastFailed
| order by failed desc
| take ${DRILLDOWN_LIMITS.failingOperations + 1}`
}

/**
 * Dataverse exceptions (plug-in and SDK failures), aggregated by problem ID.
 * Only one truncated sample message per group is projected; the caller masks
 * e-mail addresses and GUIDs before it reaches the browser.
 */
export function kqlExceptions(range: TimeRangeId, scope: EnvironmentScope): string {
  const s = checkedScope(scope)
  if (!s.organizationId) throw new Error('Exceptions require a Dataverse organization')
  return `exceptions
| where timestamp > ago(${rangeOf(range).kql})
| where cloud_RoleInstance =~ 'CDS Data Export'
| where tostring(customDimensions['organizationId']) =~ ${literal(s.organizationId)}
| summarize count_ = sum(itemCount), firstSeen = min(timestamp), lastSeen = max(timestamp),
    sampleMessage = substring(tostring(take_any(outerMessage)), 0, 200)
    by problem = tostring(problemId), exceptionType = tostring(type),
       source = coalesce(tostring(customDimensions['pluginName']), tostring(customDimensions['exceptionSource'])),
       entityName = tostring(customDimensions['entityName'])
| order by count_ desc
| take ${DRILLDOWN_LIMITS.exceptions + 1}`
}

/** Slowest Dataverse API operations and plug-ins by p95, with at least five calls. */
export function kqlSlowOperations(range: TimeRangeId, scope: EnvironmentScope): string {
  const s = checkedScope(scope)
  const limit = DRILLDOWN_LIMITS.slowOperationsPerKind + 1
  const stats = `calls = sum(itemCount), failed = sumif(itemCount, ${FAILED}), ${PERCENTILES}, maxMs = max(duration)`
  const pluginScope = s.organizationId
    ? `| where tostring(customDimensions['organizationId']) =~ ${literal(s.organizationId)}`
    : '| where false'
  return `let api = (
${dataverseRequests(range, s)}
| extend operation = replace_regex(tostring(operation_Name), ${GUID_PATTERN}, '{id}')
| summarize ${stats} by name = operation
| where calls >= 5
| top ${limit} by p95Ms desc
| extend opKind = 'api');
let plugins = (
dependencies
| where timestamp > ago(${rangeOf(range).kql})
| where cloud_RoleInstance =~ 'CDS Data Export'
| where type =~ 'Plugin'
${pluginScope}
| summarize ${stats} by name = tostring(name)
| where calls >= 5
| top ${limit} by p95Ms desc
| extend opKind = 'plugin');
union api, plugins
| project opKind, name, calls, failed, p50Ms, p95Ms, p99Ms, maxMs
| order by p95Ms desc`
}
