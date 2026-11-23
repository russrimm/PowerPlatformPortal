/**
 * Pure helpers that describe Dataverse solution metadata. Safe for both server
 * and client code: no network, no token, no `server-only` import.
 *
 * Option labels follow the Dataverse Web API reference (`solution`,
 * `msdyn_solutionhistory`, `solutioncomponent`, `dependency`). When the server
 * returns an `OData.Community.Display.V1.FormattedValue` annotation it wins over
 * these maps, so environments with extra option values still read correctly.
 */

export const FORMATTED_VALUE_ANNOTATION = 'OData.Community.Display.V1.FormattedValue'

export type DataverseRow = Record<string, unknown>

/** Outcome of one metadata section. A failed section never looks like an empty one. */
export type SolutionSectionStatus = 'ok' | 'failed' | 'skipped'

export interface SolutionSection<T> {
  status: SolutionSectionStatus
  data?: T
  /** Static, safe description of the failure. Never an upstream message. */
  error?: string
  /** True when a result limit was reached and more rows exist upstream. */
  truncated?: boolean
}

export function formattedValue(row: DataverseRow, field: string): string | undefined {
  const value = row[`${field}@${FORMATTED_VALUE_ANNOTATION}`]
  return typeof value === 'string' && value.trim() ? value : undefined
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

export function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  return undefined
}

function isRecord(value: unknown): value is DataverseRow {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// ── Solution record ────────────────────────────────────────────────────────

export const SOLUTION_UNIQUE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/

export const SOLUTION_TYPE_LABELS: Readonly<Record<number, string>> = {
  0: 'None',
  1: 'Snapshot',
  2: 'Internal',
}

export const SOURCE_CONTROL_SYNC_LABELS: Readonly<Record<number, string>> = {
  0: 'Not started',
  1: 'Initial sync in progress',
  2: 'Errors in initial sync',
  3: 'Pending changes to be committed',
  4: 'Committed',
}

/** Every documented, supported `solution` column the details view reads. */
export const SOLUTION_DETAIL_COLUMNS = [
  'solutionid',
  'uniquename',
  'friendlyname',
  'description',
  'version',
  'ismanaged',
  'isvisible',
  'isapimanaged',
  'solutiontype',
  'createdon',
  'modifiedon',
  'installedon',
  'updatedon',
  'templatesuffix',
  'solutionpackageversion',
  'thumbprint',
  'upgradeinfo',
  'enabledforsourcecontrolintegration',
  'sourcecontrolsyncstatus',
  '_parentsolutionid_value',
  '_publisherid_value',
  '_configurationpageid_value',
] as const

/** Columns every supported organization exposes; used when a wider select is rejected. */
export const SOLUTION_CORE_COLUMNS = [
  'solutionid',
  'uniquename',
  'friendlyname',
  'description',
  'version',
  'ismanaged',
  'isvisible',
  'createdon',
  'modifiedon',
  'installedon',
  '_parentsolutionid_value',
  '_publisherid_value',
] as const

export const SOLUTION_PUBLISHER_EXPAND =
  'publisherid($select=publisherid,uniquename,friendlyname,description,customizationprefix,customizationoptionvalueprefix,isreadonly,supportingwebsiteurl)'
export const SOLUTION_USER_EXPAND = (nav: 'createdby' | 'modifiedby') => `${nav}($select=systemuserid,fullname)`
export const SOLUTION_PARENT_EXPAND = 'parentsolutionid($select=solutionid,uniquename,friendlyname,version)'

export interface SolutionPublisherInfo {
  id?: string
  uniqueName?: string
  displayName?: string
  description?: string
  prefix?: string
  optionValuePrefix?: number
  isReadOnly?: boolean
  websiteUrl?: string
}

export interface SolutionPersonInfo {
  id?: string
  name?: string
}

export interface ParentSolutionInfo {
  id?: string
  uniqueName?: string
  displayName?: string
  version?: string
}

export interface SolutionMetadata {
  solutionId: string
  uniqueName?: string
  displayName?: string
  description?: string
  version?: string
  isManaged?: boolean
  isVisible?: boolean
  isApiManaged?: boolean
  solutionType?: { code: number; label: string }
  /** A patch has a parent solution; every other solution is a base solution. */
  isPatch: boolean
  parentSolution?: ParentSolutionInfo
  publisher?: SolutionPublisherInfo
  createdOn?: string
  modifiedOn?: string
  installedOn?: string
  updatedOn?: string
  createdBy?: SolutionPersonInfo
  modifiedBy?: SolutionPersonInfo
  templateSuffix?: string
  solutionPackageVersion?: string
  /** Thumbprint of the signing certificate. Public by design. */
  signatureThumbprint?: string
  /** True when Dataverse reports component info for a pending solution upgrade. */
  hasUpgradeInfo: boolean
  configurationPageId?: string
  sourceControl: {
    enabled?: boolean
    syncStatus?: number
    syncStatusLabel?: string
  }
}

function normalizePerson(value: unknown, idFallback?: unknown): SolutionPersonInfo | undefined {
  const row = isRecord(value) ? value : undefined
  const id = asString(row?.systemuserid) ?? asString(idFallback)
  const name = asString(row?.fullname)
  return id || name ? { id, name } : undefined
}

function normalizePublisher(value: unknown, idFallback?: unknown): SolutionPublisherInfo | undefined {
  const row = isRecord(value) ? value : undefined
  const id = asString(row?.publisherid) ?? asString(idFallback)
  if (!row && !id) return undefined
  return {
    id,
    uniqueName: asString(row?.uniquename),
    displayName: asString(row?.friendlyname),
    description: asString(row?.description),
    prefix: asString(row?.customizationprefix),
    optionValuePrefix: asNumber(row?.customizationoptionvalueprefix),
    isReadOnly: asBoolean(row?.isreadonly),
    websiteUrl: asString(row?.supportingwebsiteurl),
  }
}

function normalizeParent(value: unknown, idFallback?: unknown): ParentSolutionInfo | undefined {
  const row = isRecord(value) ? value : undefined
  const id = asString(row?.solutionid) ?? asString(idFallback)
  if (!row && !id) return undefined
  return {
    id,
    uniqueName: asString(row?.uniquename),
    displayName: asString(row?.friendlyname),
    version: asString(row?.version),
  }
}

/** Normalize one `solutions` row, with or without `$expand` navigation objects. */
export function normalizeSolutionRow(row: DataverseRow, fallbackSolutionId = ''): SolutionMetadata {
  const solutionType = asNumber(row.solutiontype)
  const syncStatus = asNumber(row.sourcecontrolsyncstatus)
  const parent = normalizeParent(row.parentsolutionid, row._parentsolutionid_value)
  return {
    solutionId: asString(row.solutionid) ?? fallbackSolutionId,
    uniqueName: asString(row.uniquename),
    displayName: asString(row.friendlyname),
    description: asString(row.description),
    version: asString(row.version),
    isManaged: asBoolean(row.ismanaged),
    isVisible: asBoolean(row.isvisible),
    isApiManaged: asBoolean(row.isapimanaged),
    solutionType:
      solutionType === undefined
        ? undefined
        : { code: solutionType, label: formattedValue(row, 'solutiontype') ?? SOLUTION_TYPE_LABELS[solutionType] ?? `Type ${solutionType}` },
    isPatch: Boolean(parent?.id),
    parentSolution: parent,
    publisher: normalizePublisher(row.publisherid, row._publisherid_value),
    createdOn: asString(row.createdon),
    modifiedOn: asString(row.modifiedon),
    installedOn: asString(row.installedon),
    updatedOn: asString(row.updatedon),
    createdBy: normalizePerson(row.createdby, row._createdby_value),
    modifiedBy: normalizePerson(row.modifiedby, row._modifiedby_value),
    templateSuffix: asString(row.templatesuffix),
    solutionPackageVersion: asString(row.solutionpackageversion),
    signatureThumbprint: asString(row.thumbprint),
    hasUpgradeInfo: typeof row.upgradeinfo === 'string' && row.upgradeinfo.trim().length > 0,
    configurationPageId: asString(row._configurationpageid_value),
    sourceControl: {
      enabled: asBoolean(row.enabledforsourcecontrolintegration),
      syncStatus,
      syncStatusLabel:
        syncStatus === undefined
          ? undefined
          : formattedValue(row, 'sourcecontrolsyncstatus') ?? SOURCE_CONTROL_SYNC_LABELS[syncStatus] ?? `Status ${syncStatus}`,
    },
  }
}

// ── Versions and the staged-upgrade (holding) solution ─────────────────────

export function parseSolutionVersion(version: string | undefined | null): number[] | null {
  if (!version) return null
  const parts = version.trim().split('.')
  if (parts.length < 1 || parts.length > 4) return null
  const numbers = parts.map((part) => (/^\d{1,9}$/.test(part) ? Number(part) : Number.NaN))
  return numbers.some(Number.isNaN) ? null : numbers
}

/** Negative when `a` is older than `b`; `null` when either value is not a solution version. */
export function compareSolutionVersions(a: string | undefined | null, b: string | undefined | null): number | null {
  const left = parseSolutionVersion(a)
  const right = parseSolutionVersion(b)
  if (!left || !right) return null
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const delta = (left[i] ?? 0) - (right[i] ?? 0)
    if (delta !== 0) return delta
  }
  return 0
}

/** Dataverse names the holding solution created by a staged upgrade `<uniquename>_Upgrade`. */
export function holdingSolutionUniqueName(uniqueName: string): string {
  return `${uniqueName}_Upgrade`
}

// ── Solution history ───────────────────────────────────────────────────────

export const SOLUTION_HISTORY_OPERATION_LABELS: Readonly<Record<number, string>> = {
  0: 'Import',
  1: 'Uninstall',
  2: 'Export',
  3: 'Publish',
  4: 'Publish all',
  5: 'Language provision',
  6: 'Import translation',
  7: 'Ribbon metadata generation',
  8: 'Workflow set state',
  9: 'None',
  10: 'Export (lite)',
  11: 'Updating missing packages',
}

export const SOLUTION_HISTORY_SUBOPERATION_LABELS: Readonly<Record<number, string>> = {
  0: 'None',
  1: 'New',
  2: 'Upgrade',
  3: 'Update',
  4: 'Delete',
  5: 'Inline upgrade',
  6: 'Waiting for missing packages',
  7: 'Installed missing packages',
  8: 'Failed installing missing packages',
}

export const SOLUTION_HISTORY_STATUS_LABELS: Readonly<Record<number, string>> = {
  0: 'Started',
  1: 'Completed',
  2: 'Queued',
}

export type SolutionHistoryOutcome = 'success' | 'failure' | 'unknown'

/**
 * `msdyn_result` is a Boolean column (true = Success, false = Failure). Older
 * payloads and formatted values can also arrive as 1/0 or a label, so every
 * shape is accepted and anything else stays `unknown` instead of reading as a failure.
 */
export function solutionHistoryOutcome(result: unknown, formatted?: string): SolutionHistoryOutcome {
  if (typeof result === 'boolean') return result ? 'success' : 'failure'
  if (result === 1 || result === '1') return 'success'
  if (result === 0 || result === '0') return 'failure'
  const label = formatted?.trim().toLowerCase()
  if (label === 'success') return 'success'
  if (label === 'failure' || label === 'failed') return 'failure'
  return 'unknown'
}

export interface SolutionHistoryEntry {
  id: string
  solutionName?: string
  solutionId?: string
  solutionVersion?: string
  packageName?: string
  packageVersion?: string
  publisherName?: string
  operation?: { code: number; label: string }
  suboperation?: { code: number; label: string }
  status?: { code: number; label: string }
  outcome: SolutionHistoryOutcome
  isManaged?: boolean
  isPatch?: boolean
  overwroteCustomizations?: boolean
  startedOn?: string
  endedOn?: string
  totalTimeSeconds?: number
  retryCount?: number
  activityId?: string
  correlationId?: string
  description?: string
  errorCode?: string
  /** Dataverse's own failure text. Show it to administrators; do not log it. */
  exceptionMessage?: string
}

export const SOLUTION_HISTORY_COLUMNS = [
  'msdyn_solutionhistoryid',
  'msdyn_name',
  'msdyn_activityid',
  'msdyn_correlationid',
  'msdyn_starttime',
  'msdyn_endtime',
  'msdyn_totaltime',
  'msdyn_operation',
  'msdyn_suboperation',
  'msdyn_status',
  'msdyn_result',
  'msdyn_solutionid',
  'msdyn_solutionversion',
  'msdyn_packagename',
  'msdyn_packageversion',
  'msdyn_publishername',
  'msdyn_ismanaged',
  'msdyn_ispatch',
  'msdyn_isoverwritecustomizations',
  'msdyn_retrycount',
  'msdyn_solutionhistorydescription',
  'msdyn_errorcode',
  'msdyn_exceptionmessage',
] as const

function labeledOption(
  row: DataverseRow,
  field: string,
  labels: Readonly<Record<number, string>>,
): { code: number; label: string } | undefined {
  const code = asNumber(row[field])
  if (code === undefined) return undefined
  return { code, label: formattedValue(row, field) ?? labels[code] ?? `Unknown (${code})` }
}

export function normalizeSolutionHistoryRow(row: DataverseRow): SolutionHistoryEntry {
  return {
    id: asString(row.msdyn_solutionhistoryid) ?? '',
    solutionName: asString(row.msdyn_name),
    solutionId: asString(row.msdyn_solutionid),
    solutionVersion: asString(row.msdyn_solutionversion),
    packageName: asString(row.msdyn_packagename),
    packageVersion: asString(row.msdyn_packageversion),
    publisherName: asString(row.msdyn_publishername),
    operation: labeledOption(row, 'msdyn_operation', SOLUTION_HISTORY_OPERATION_LABELS),
    suboperation: labeledOption(row, 'msdyn_suboperation', SOLUTION_HISTORY_SUBOPERATION_LABELS),
    status: labeledOption(row, 'msdyn_status', SOLUTION_HISTORY_STATUS_LABELS),
    outcome: solutionHistoryOutcome(row.msdyn_result, formattedValue(row, 'msdyn_result')),
    isManaged: asBoolean(row.msdyn_ismanaged),
    isPatch: asBoolean(row.msdyn_ispatch),
    overwroteCustomizations: asBoolean(row.msdyn_isoverwritecustomizations),
    startedOn: asString(row.msdyn_starttime),
    endedOn: asString(row.msdyn_endtime),
    totalTimeSeconds: asNumber(row.msdyn_totaltime),
    retryCount: asNumber(row.msdyn_retrycount),
    activityId: asString(row.msdyn_activityid),
    correlationId: asString(row.msdyn_correlationid),
    description: asString(row.msdyn_solutionhistorydescription),
    errorCode: asString(row.msdyn_errorcode),
    exceptionMessage: asString(row.msdyn_exceptionmessage),
  }
}

// ── Component types ────────────────────────────────────────────────────────

/** Documented `solutioncomponent.componenttype` values. Environment-specific types fall back to the server label. */
export const COMPONENT_TYPE_LABELS: Readonly<Record<number, string>> = {
  1: 'Table',
  2: 'Column',
  3: 'Relationship',
  9: 'Choice (option set)',
  10: 'Table relationship',
  14: 'Table key',
  20: 'Security role',
  21: 'Security role privilege',
  24: 'Form',
  26: 'View',
  29: 'Cloud flow or workflow',
  31: 'Report',
  36: 'Email template',
  44: 'Duplicate detection rule',
  59: 'Chart',
  60: 'System form',
  61: 'Web resource',
  62: 'Site map',
  63: 'Connection role',
  64: 'Complex control',
  66: 'Custom control',
  70: 'Field security profile',
  71: 'Field permission',
  90: 'Plug-in type',
  91: 'Plug-in assembly',
  92: 'SDK message processing step',
  93: 'SDK message processing step image',
  95: 'Service endpoint',
  150: 'Routing rule',
  152: 'SLA',
  300: 'Canvas app',
  371: 'Connector',
  372: 'Connector',
  380: 'Environment variable',
  381: 'Environment variable value',
  400: 'AI project type',
  401: 'AI project',
  402: 'AI configuration',
}

export function componentTypeLabel(type: number, serverLabel?: string): string {
  return serverLabel?.trim() || COMPONENT_TYPE_LABELS[type] || `Component type ${type}`
}

export const DEPENDENCY_TYPE_LABELS: Readonly<Record<number, string>> = {
  0: 'None',
  1: 'Solution internal',
  2: 'Published',
  4: 'Unpublished',
}

export interface SolutionDependency {
  id?: string
  requiredComponentType?: number
  requiredComponentTypeLabel?: string
  requiredComponentId?: string
  dependentComponentType?: number
  dependentComponentTypeLabel?: string
  dependentComponentId?: string
  dependencyType?: { code: number; label: string }
}

/** Normalize a `dependency` row returned by `RetrieveMissingDependencies`. */
export function normalizeDependencyRow(row: DataverseRow): SolutionDependency {
  const requiredType = asNumber(row.requiredcomponenttype)
  const dependentType = asNumber(row.dependentcomponenttype)
  return {
    id: asString(row.dependencyid),
    requiredComponentType: requiredType,
    requiredComponentTypeLabel:
      requiredType === undefined ? undefined : componentTypeLabel(requiredType, formattedValue(row, 'requiredcomponenttype')),
    requiredComponentId: asString(row.requiredcomponentobjectid),
    dependentComponentType: dependentType,
    dependentComponentTypeLabel:
      dependentType === undefined ? undefined : componentTypeLabel(dependentType, formattedValue(row, 'dependentcomponenttype')),
    dependentComponentId: asString(row.dependentcomponentobjectid),
    dependencyType: labeledOption(row, 'dependencytype', DEPENDENCY_TYPE_LABELS),
  }
}

// ── Readiness of environment-specific values ───────────────────────────────

export type ComponentReadinessStatus = 'ready' | 'needs-attention' | 'unknown'

export interface ComponentReadiness {
  status: ComponentReadinessStatus
  /** Short, static reason shown next to the component. */
  reason?: string
}

/** `type` option values of `environmentvariabledefinition`. */
export const ENVIRONMENT_VARIABLE_TYPE_LABELS: Readonly<Record<number, string>> = {
  100000000: 'Text',
  100000001: 'Number',
  100000002: 'Yes/No',
  100000003: 'JSON',
  100000004: 'Data source',
  100000005: 'Secret',
}

/**
 * An environment variable needs a current value or a default before apps and
 * flows can use it. Only presence is reported, never the value: values can be
 * endpoints or secret references.
 */
export function environmentVariableReadiness(hasDefaultValue: boolean, hasCurrentValue: boolean): ComponentReadiness {
  if (hasCurrentValue) return { status: 'ready', reason: 'Has a current value' }
  if (hasDefaultValue) return { status: 'ready', reason: 'Uses the default value' }
  return { status: 'needs-attention', reason: 'No current or default value' }
}

/** A connection reference without a bound connection fails flows and apps that use it. */
export function connectionReferenceReadiness(connectionId: string | undefined, isActive: boolean): ComponentReadiness {
  if (!isActive) return { status: 'needs-attention', reason: 'Connection reference is inactive' }
  if (!connectionId) return { status: 'needs-attention', reason: 'No connection is bound' }
  return { status: 'ready', reason: 'Connection is bound' }
}

/** `/providers/Microsoft.PowerApps/apis/shared_office365` becomes `office365`. */
export function connectorDisplayName(connectorId: string | undefined): string | undefined {
  if (!connectorId) return undefined
  const segment = connectorId.split('/').filter(Boolean).pop()
  if (!segment) return undefined
  return segment.replace(/^shared_/i, '')
}

// ── API response shapes shared by the routes and the pages ─────────────────

export interface SolutionPatchSummary {
  id: string
  uniqueName?: string
  displayName?: string
  version?: string
  isManaged?: boolean
  createdOn?: string
  modifiedOn?: string
}

export interface StagedUpgradeSummary {
  id: string
  uniqueName: string
  displayName?: string
  version?: string
  createdOn?: string
}

export interface SolutionDetails {
  solutionId: string
  generatedAt: string
  solution: SolutionMetadata
  /** True when this organization rejected the full column list and only core columns were read. */
  metadataLimited: boolean
  patches: SolutionSection<SolutionPatchSummary[]>
  stagedUpgrade: SolutionSection<StagedUpgradeSummary | null>
  history: SolutionSection<SolutionHistoryEntry[]>
  dependencies: SolutionSection<SolutionDependency[]>
}

export interface ComponentItem {
  id: string
  displayName?: string
  secondary?: string
  managed?: boolean
  modifiedOn?: string
  state?: string
  readiness?: ComponentReadiness
  /** False when Dataverse returned no readable row for this ID, so only the raw ID is shown. */
  resolved: boolean
}

export interface ComponentCategory {
  componentType: number
  label: string
  /** True when friendly names were requested for this type. */
  hydrated: boolean
  count: number
  resolvedCount: number
  /** True when at least one lookup for this type failed, so some rows show only an ID. */
  hydrationFailed: boolean
  items: ComponentItem[]
}

export interface SolutionSummary {
  solutionid?: string
  solutionidunique?: string
  uniquename?: string
  friendlyname?: string
  version?: string
  ismanaged?: boolean
}

export interface SolutionComponents {
  solutionId: string
  solution: SolutionSummary | null
  total: number
  categoryCount: number
  /** True when the page cap stopped the component walk before Dataverse ran out of rows. */
  truncated: boolean
  categories: ComponentCategory[]
}

export interface DeploymentReadiness {
  environmentVariablesMissingValue: number
  environmentVariablesTotal: number
  connectionReferencesUnbound: number
  connectionReferencesTotal: number
  unresolvedComponents: number
  /** Component types whose friendly-name lookup failed. */
  categoriesWithFailedLookups: number
}

/** Summarize what must be fixed before this solution can run in a new environment. */
export function summarizeDeploymentReadiness(categories: readonly ComponentCategory[]): DeploymentReadiness {
  const summary: DeploymentReadiness = {
    environmentVariablesMissingValue: 0,
    environmentVariablesTotal: 0,
    connectionReferencesUnbound: 0,
    connectionReferencesTotal: 0,
    unresolvedComponents: 0,
    categoriesWithFailedLookups: 0,
  }
  for (const category of categories) {
    if (category.hydrationFailed) summary.categoriesWithFailedLookups++
    const isEnvVar = category.componentType === 380
    const isConnectionReference = /connection reference/i.test(category.label)
    for (const item of category.items) {
      if (!item.resolved) summary.unresolvedComponents++
      if (isEnvVar && item.resolved) {
        summary.environmentVariablesTotal++
        if (item.readiness?.status === 'needs-attention') summary.environmentVariablesMissingValue++
      }
      if (isConnectionReference && item.resolved) {
        summary.connectionReferencesTotal++
        if (item.readiness?.status === 'needs-attention') summary.connectionReferencesUnbound++
      }
    }
  }
  return summary
}

// ── Dataverse error classification ─────────────────────────────────────────

export type DataverseSolutionErrorKind =
  | 'target_access_denied'
  | 'missing_connection_references'
  | 'missing_dependencies'
  | 'conflict'
  | 'unknown'

export interface ClassifiedDataverseError {
  kind: DataverseSolutionErrorKind
  /** Dataverse's own error code, such as `0x80072560`. */
  code?: string
  /** Logical names of connection references the target lacks. */
  connectionReferences?: string[]
}

const NOT_AN_ORG_MEMBER = '0x80072560'
const MAX_REPORTED_CONNECTION_REFERENCES = 25

/**
 * Reduce a Dataverse error body to a small, safe classification. The raw body
 * is never forwarded: it can embed record names and stack text.
 */
export function classifyDataverseSolutionError(body: unknown): ClassifiedDataverseError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : undefined
  const code = asString(error?.code)
  const message = (asString(error?.message) ?? '').toLowerCase()

  if (code === NOT_AN_ORG_MEMBER || message.includes('not a member of the organization')) {
    return { kind: 'target_access_denied', code }
  }
  if (message.includes('connection reference') && message.includes('failed to find')) {
    const names = [...(asString(error?.message) ?? '').matchAll(/'([A-Za-z0-9_.-]{1,128})'/g)].map((match) => match[1])
    return {
      kind: 'missing_connection_references',
      code,
      connectionReferences: [...new Set(names)].slice(0, MAX_REPORTED_CONNECTION_REFERENCES),
    }
  }
  if (message.includes('missing dependenc') || message.includes('required component')) {
    return { kind: 'missing_dependencies', code }
  }
  if (message.includes('already exists') || message.includes('duplicate')) {
    return { kind: 'conflict', code }
  }
  return { kind: 'unknown', code }
}
