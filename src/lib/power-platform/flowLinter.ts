export type FlowLintSeverity = 'critical' | 'high' | 'medium' | 'low'

export interface FlowLintFinding {
  readonly id: string
  readonly severity: FlowLintSeverity
  readonly category: 'schema' | 'security' | 'reliability' | 'performance' | 'alm' | 'maintainability'
  readonly message: string
  readonly recommendation: string
  readonly path?: string
  readonly actionName?: string
}

export interface FlowLintSummary {
  readonly totalTriggers: number
  readonly totalActions: number
  readonly totalConnections: number
  readonly totalParameters: number
  readonly actionsWithRetryPolicy: number
  readonly actionsWithSecureData: number
  readonly failureHandlers: number
  readonly maxNestedLoopDepth: number
}

export interface FlowLintResult {
  readonly summary: FlowLintSummary
  readonly findings: readonly FlowLintFinding[]
}

interface WorkflowDefinition {
  readonly triggers?: Record<string, WorkflowNode>
  readonly actions?: Record<string, WorkflowNode>
  readonly parameters?: Record<string, WorkflowParameter>
  readonly contentVersion?: string
  readonly $schema?: string
}

interface WorkflowParameter {
  readonly type?: string
  readonly defaultValue?: unknown
  readonly metadata?: Record<string, unknown>
}

interface WorkflowNode {
  readonly type?: string
  readonly kind?: string
  readonly inputs?: unknown
  readonly expression?: unknown
  readonly actions?: Record<string, WorkflowNode>
  readonly else?: { readonly actions?: Record<string, WorkflowNode> }
  readonly cases?: Record<string, { readonly actions?: Record<string, WorkflowNode> }>
  readonly default?: { readonly actions?: Record<string, WorkflowNode> }
  readonly runAfter?: Record<string, string[]>
  readonly runtimeConfiguration?: {
    readonly concurrency?: { readonly repetitions?: number }
    readonly secureData?: { readonly properties?: string[] }
  }
  readonly retryPolicy?: { readonly type?: string }
  readonly trackedProperties?: unknown
  readonly foreach?: unknown
}

interface ActionEntry {
  readonly name: string
  readonly action: WorkflowNode
  readonly path: string
  readonly loopDepth: number
}

const FAILURE_STATUSES = new Set(['Failed', 'TimedOut', 'Skipped'])
const SUCCESS_STATUSES = new Set(['Succeeded'])
const SECRET_NAME_PATTERN = /secret|password|passwd|pwd|token|apikey|api_key|accesskey|connectionstring|credential|authorization/i
const SECRET_VALUE_PATTERN = /bearer\s+[a-z0-9._~+/-]+=*|sharedaccesssignature|sig=/i
const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const URL_PATTERN = /https?:\/\/[^\s"']+/gi

export function lintFlowDefinition(flowDefinition: unknown): FlowLintResult {
  const definition = getWorkflowDefinition(flowDefinition)
  const connectionReferences = getConnectionReferences(flowDefinition)
  const findings: FlowLintFinding[] = []

  if (!definition) {
    return {
      summary: emptySummary(),
      findings: [
        {
          id: 'schema.invalid-definition',
          severity: 'critical',
          category: 'schema',
          message: 'Flow definition is not a valid workflow definition object.',
          recommendation: 'Export the flow again and verify the definition contains triggers and actions before analysis.',
          path: 'definition'
        }
      ]
    }
  }

  const triggers = definition.triggers ?? {}
  const actions = definition.actions ?? {}
  const parameters = definition.parameters ?? {}
  const actionEntries = collectActions(actions)
  const actionNames = new Set(actionEntries.map((entry) => entry.name))

  if (!isPlainRecord(definition.triggers) || Object.keys(triggers).length === 0) {
    findings.push({
      id: 'schema.missing-triggers',
      severity: 'critical',
      category: 'schema',
      message: 'The workflow definition has no valid triggers.',
      recommendation: 'Add or repair the trigger definition so the flow has a clear entry point.',
      path: 'definition.triggers'
    })
  }

  if (!isPlainRecord(definition.actions)) {
    findings.push({
      id: 'schema.invalid-actions',
      severity: 'high',
      category: 'schema',
      message: 'The workflow definition actions collection is missing or invalid.',
      recommendation: 'Verify the exported workflow JSON includes an object-valued actions property.',
      path: 'definition.actions'
    })
  }

  lintParameters(parameters, findings)
  lintConnectionReferences(connectionReferences, findings)
  lintTriggers(triggers, findings)
  lintActions(actionEntries, actionNames, findings)
  lintGlobalFailureHandling(actionEntries, findings)

  return {
    summary: {
      totalTriggers: Object.keys(triggers).length,
      totalActions: actionEntries.length,
      totalConnections: Object.keys(connectionReferences).length,
      totalParameters: Object.keys(parameters).length,
      actionsWithRetryPolicy: actionEntries.filter((entry) => entry.action.retryPolicy).length,
      actionsWithSecureData: actionEntries.filter((entry) => hasSecureData(entry.action)).length,
      failureHandlers: actionEntries.filter((entry) => hasFailureRunAfter(entry.action)).length,
      maxNestedLoopDepth: Math.max(0, ...actionEntries.map((entry) => entry.loopDepth))
    },
    findings: dedupeFindings(findings)
  }
}

export function formatFlowLintFindingsForPrompt(result: FlowLintResult, maxFindings = 15): string {
  const topFindings = [...result.findings]
    .sort((left, right) => severityRank(right.severity) - severityRank(left.severity))
    .slice(0, maxFindings)

  const findingLines = topFindings.length > 0
    ? topFindings.map((finding) => {
      const location = finding.actionName ? ` (${finding.actionName})` : finding.path ? ` (${finding.path})` : ''
      return `- ${finding.severity.toUpperCase()} ${finding.category}${location}: ${finding.message} Recommendation: ${finding.recommendation}`
    }).join('\n')
    : '- No deterministic lint findings detected.'

  return `Workflow lint summary:
- Triggers: ${result.summary.totalTriggers}
- Actions: ${result.summary.totalActions}
- Connections: ${result.summary.totalConnections}
- Parameters: ${result.summary.totalParameters}
- Actions with explicit retry policy: ${result.summary.actionsWithRetryPolicy}
- Actions with secure inputs/outputs: ${result.summary.actionsWithSecureData}
- Failure handlers: ${result.summary.failureHandlers}
- Max nested loop depth: ${result.summary.maxNestedLoopDepth}

Deterministic lint findings:
${findingLines}`
}

function getWorkflowDefinition(flowDefinition: unknown): WorkflowDefinition | null {
  if (!isPlainRecord(flowDefinition)) return null

  const root = flowDefinition as Record<string, unknown>
  const properties = isPlainRecord(root.properties) ? root.properties as Record<string, unknown> : null
  const candidate = properties?.definition ?? root.definition ?? root

  if (!isPlainRecord(candidate)) return null
  return candidate as WorkflowDefinition
}

function getConnectionReferences(flowDefinition: unknown): Record<string, Record<string, unknown>> {
  if (!isPlainRecord(flowDefinition)) return {}

  const root = flowDefinition as Record<string, unknown>
  const properties = isPlainRecord(root.properties) ? root.properties as Record<string, unknown> : null
  const candidate = properties?.connectionReferences ?? root.connectionReferences ?? {}

  if (!isPlainRecord(candidate)) return {}
  return candidate as Record<string, Record<string, unknown>>
}

function collectActions(actions: Record<string, WorkflowNode>, parentPath = 'definition.actions', loopDepth = 0): ActionEntry[] {
  const entries: ActionEntry[] = []

  for (const [name, action] of Object.entries(actions)) {
    const path = `${parentPath}.${name}`
    const nextLoopDepth = action.type?.toLowerCase() === 'foreach' ? loopDepth + 1 : loopDepth
    entries.push({ name, action, path, loopDepth: nextLoopDepth })

    if (isPlainRecord(action.actions)) {
      entries.push(...collectActions(action.actions as Record<string, WorkflowNode>, `${path}.actions`, nextLoopDepth))
    }

    if (isPlainRecord(action.else?.actions)) {
      entries.push(...collectActions(action.else.actions as Record<string, WorkflowNode>, `${path}.else.actions`, nextLoopDepth))
    }

    if (isPlainRecord(action.cases)) {
      for (const [caseName, caseDefinition] of Object.entries(action.cases)) {
        if (isPlainRecord(caseDefinition?.actions)) {
          entries.push(...collectActions(caseDefinition.actions as Record<string, WorkflowNode>, `${path}.cases.${caseName}.actions`, nextLoopDepth))
        }
      }
    }

    if (isPlainRecord(action.default?.actions)) {
      entries.push(...collectActions(action.default.actions as Record<string, WorkflowNode>, `${path}.default.actions`, nextLoopDepth))
    }
  }

  return entries
}

function lintParameters(parameters: Record<string, WorkflowParameter>, findings: FlowLintFinding[]) {
  for (const [name, parameter] of Object.entries(parameters)) {
    const defaultValue = parameter.defaultValue
    const path = `definition.parameters.${name}.defaultValue`

    if (SECRET_NAME_PATTERN.test(name) && hasNonEmptyDefaultValue(defaultValue)) {
      findings.push({
        id: 'security.secret-parameter-default',
        severity: 'critical',
        category: 'security',
        message: `Sensitive parameter "${name}" has a default value in the flow definition.`,
        recommendation: 'Remove the default value, rotate the exposed value, and use a secret environment variable or Key Vault-backed configuration.',
        path
      })
    }

    if (typeof defaultValue === 'string' && GUID_PATTERN.test(defaultValue) && /client|tenant|subscription|appid|app_id/i.test(name)) {
      findings.push({
        id: 'maintainability.hardcoded-identifier-parameter',
        severity: 'medium',
        category: 'maintainability',
        message: `Environment-specific identifier parameter "${name}" has a hardcoded default value.`,
        recommendation: 'Move environment-specific IDs into environment variables so the flow is portable across dev, test, and production.',
        path
      })
    }
  }
}

function lintConnectionReferences(connectionReferences: Record<string, Record<string, unknown>>, findings: FlowLintFinding[]) {
  for (const [name, reference] of Object.entries(connectionReferences)) {
    const runtimeSource = reference.runtimeSource
    const connection = isPlainRecord(reference.connection) ? reference.connection as Record<string, unknown> : null

    if (runtimeSource === 'embedded') {
      findings.push({
        id: 'alm.embedded-connection-reference',
        severity: 'high',
        category: 'alm',
        message: `Connection reference "${name}" uses embedded runtime source.`,
        recommendation: 'Use solution connection references with environment-specific bindings instead of embedded runtime connections.',
        path: `properties.connectionReferences.${name}.runtimeSource`
      })
    }

    if (!connection?.connectionReferenceLogicalName) {
      findings.push({
        id: 'alm.missing-connection-reference-logical-name',
        severity: 'medium',
        category: 'alm',
        message: `Connection reference "${name}" is missing a connectionReferenceLogicalName.`,
        recommendation: 'Add a solution-aware connection reference logical name to improve import reliability across environments.',
        path: `properties.connectionReferences.${name}.connection.connectionReferenceLogicalName`
      })
    }
  }
}

function lintTriggers(triggers: Record<string, WorkflowNode>, findings: FlowLintFinding[]) {
  for (const [name, trigger] of Object.entries(triggers)) {
    const triggerType = trigger.type?.toLowerCase() ?? ''

    if (triggerType === 'request' || triggerType === 'httpwebhook') {
      findings.push({
        id: 'security.request-trigger-review',
        severity: 'high',
        category: 'security',
        message: `Trigger "${name}" exposes an HTTP entry point that should be reviewed for authentication and replay protection.`,
        recommendation: 'Confirm the endpoint is not anonymously callable beyond the intended audience and avoid passing secrets through query strings or unsecured payloads.',
        path: `definition.triggers.${name}`
      })
    }

    if (containsInsecureUrl(trigger)) {
      findings.push({
        id: 'security.insecure-trigger-url',
        severity: 'high',
        category: 'security',
        message: `Trigger "${name}" contains an insecure HTTP URL.`,
        recommendation: 'Use HTTPS endpoints for all external calls and webhook trigger configuration.',
        path: `definition.triggers.${name}`
      })
    }
  }
}

function lintActions(actionEntries: readonly ActionEntry[], actionNames: ReadonlySet<string>, findings: FlowLintFinding[]) {
  for (const entry of actionEntries) {
    const { action, name, path } = entry
    const actionType = action.type?.toLowerCase() ?? ''

    lintRunAfter(entry, actionNames, findings)

    if ((actionType === 'http' || actionType === 'openapiconnection') && !action.retryPolicy) {
      findings.push({
        id: 'reliability.missing-explicit-retry-policy',
        severity: 'medium',
        category: 'reliability',
        message: `Action "${name}" calls an external service without an explicit retry policy.`,
        recommendation: 'Set a retry policy intentionally: exponential for transient-safe operations, fixed for controlled retries, or none for non-idempotent operations.',
        actionName: name,
        path: `${path}.retryPolicy`
      })
    }

    if (action.retryPolicy?.type?.toLowerCase() === 'none' && (actionType === 'http' || actionType === 'openapiconnection')) {
      findings.push({
        id: 'reliability.retry-disabled-external-call',
        severity: 'low',
        category: 'reliability',
        message: `Action "${name}" disables retries for an external call.`,
        recommendation: 'Confirm this is intentional, especially for APIs that can return transient 429 or 5xx responses.',
        actionName: name,
        path: `${path}.retryPolicy`
      })
    }

    if (requiresSecureData(action) && !hasSecureData(action)) {
      findings.push({
        id: 'security.missing-secure-data',
        severity: 'high',
        category: 'security',
        message: `Action "${name}" may process sensitive data but does not hide inputs or outputs in run history.`,
        recommendation: 'Set runtimeConfiguration.secureData.properties to include inputs, outputs, or both for steps that handle secrets, tokens, PII, or authorization headers.',
        actionName: name,
        path: `${path}.runtimeConfiguration.secureData`
      })
    }

    const repetitions = action.runtimeConfiguration?.concurrency?.repetitions
    if (actionType === 'foreach' && typeof repetitions === 'number' && repetitions > 10) {
      findings.push({
        id: 'performance.high-foreach-concurrency',
        severity: repetitions > 20 ? 'high' : 'medium',
        category: 'performance',
        message: `ForEach action "${name}" allows ${repetitions} concurrent iterations.`,
        recommendation: 'Confirm downstream connectors and APIs can tolerate this concurrency, or lower it to avoid throttling and ordering issues.',
        actionName: name,
        path: `${path}.runtimeConfiguration.concurrency.repetitions`
      })
    }

    if (entry.loopDepth > 1) {
      findings.push({
        id: 'performance.nested-foreach',
        severity: 'medium',
        category: 'performance',
        message: `Action "${name}" is inside nested ForEach loops.`,
        recommendation: 'Review nested loops for API call amplification, connector throttling, and long-running executions.',
        actionName: name,
        path
      })
    }

    if (containsInsecureUrl(action)) {
      findings.push({
        id: 'security.insecure-action-url',
        severity: 'high',
        category: 'security',
        message: `Action "${name}" contains an insecure HTTP URL.`,
        recommendation: 'Use HTTPS for external endpoints unless the URL is explicitly localhost-only.',
        actionName: name,
        path
      })
    }

    for (const hardcodedUrl of getHardcodedUrls(action)) {
      findings.push({
        id: 'maintainability.hardcoded-url',
        severity: 'low',
        category: 'maintainability',
        message: `Action "${name}" contains hardcoded URL "${hardcodedUrl}".`,
        recommendation: 'Move environment-specific URLs into environment variables or parameters.',
        actionName: name,
        path
      })
    }
  }
}

function lintRunAfter(entry: ActionEntry, actionNames: ReadonlySet<string>, findings: FlowLintFinding[]) {
  const runAfter = entry.action.runAfter
  if (!runAfter) return

  for (const [dependency, statuses] of Object.entries(runAfter)) {
    if (!actionNames.has(dependency)) {
      findings.push({
        id: 'schema.runafter-unknown-action',
        severity: 'high',
        category: 'schema',
        message: `Action "${entry.name}" has runAfter dependency on missing action "${dependency}".`,
        recommendation: 'Repair the runAfter dependency so it references an existing action in the workflow definition.',
        actionName: entry.name,
        path: `${entry.path}.runAfter.${dependency}`
      })
    }

    if (!Array.isArray(statuses) || statuses.length === 0) {
      findings.push({
        id: 'schema.runafter-invalid-statuses',
        severity: 'medium',
        category: 'schema',
        message: `Action "${entry.name}" has an invalid runAfter status list for dependency "${dependency}".`,
        recommendation: 'Use valid runAfter status arrays such as Succeeded, Failed, Skipped, and TimedOut.',
        actionName: entry.name,
        path: `${entry.path}.runAfter.${dependency}`
      })
    }

    if (Array.isArray(statuses) && statuses.some((status) => !FAILURE_STATUSES.has(status) && !SUCCESS_STATUSES.has(status))) {
      findings.push({
        id: 'schema.runafter-unknown-status',
        severity: 'medium',
        category: 'schema',
        message: `Action "${entry.name}" uses a non-standard runAfter status for dependency "${dependency}".`,
        recommendation: 'Use only supported runAfter statuses: Succeeded, Failed, Skipped, and TimedOut.',
        actionName: entry.name,
        path: `${entry.path}.runAfter.${dependency}`
      })
    }
  }
}

function lintGlobalFailureHandling(actionEntries: readonly ActionEntry[], findings: FlowLintFinding[]) {
  if (actionEntries.length < 3) return

  const hasFailureHandler = actionEntries.some((entry) => hasFailureRunAfter(entry.action))
  if (!hasFailureHandler) {
    findings.push({
      id: 'reliability.no-explicit-failure-handler',
      severity: 'medium',
      category: 'reliability',
      message: 'The flow does not appear to include any explicit Failed, TimedOut, or Skipped runAfter handling.',
      recommendation: 'Add scope-based Try/Catch/Finally handling or dedicated notification/logging actions for failed and timed-out branches.',
      path: 'definition.actions'
    })
  }
}

function hasFailureRunAfter(action: WorkflowNode): boolean {
  return Object.values(action.runAfter ?? {}).some((statuses) => statuses.some((status) => FAILURE_STATUSES.has(status)))
}

function hasSecureData(action: WorkflowNode): boolean {
  const properties = action.runtimeConfiguration?.secureData?.properties
  return Array.isArray(properties) && properties.some((property) => property === 'inputs' || property === 'outputs')
}

function requiresSecureData(action: WorkflowNode): boolean {
  const actionType = action.type?.toLowerCase() ?? ''
  const serialized = JSON.stringify({ inputs: action.inputs, trackedProperties: action.trackedProperties }).toLowerCase()

  return actionType === 'response' ||
    actionType === 'http' ||
    SECRET_NAME_PATTERN.test(serialized) ||
    SECRET_VALUE_PATTERN.test(serialized)
}

function containsInsecureUrl(value: unknown): boolean {
  const serialized = JSON.stringify(value) ?? ''
  return serialized.includes('http://') && !serialized.includes('http://localhost')
}

function getHardcodedUrls(value: unknown): string[] {
  const serialized = JSON.stringify(value) ?? ''
  const urls = serialized.match(URL_PATTERN) ?? []

  return [...new Set(urls)]
    .filter((url) => !url.includes('localhost'))
    .filter((url) => !url.includes('@parameters(') && !url.includes('@{parameters('))
    .slice(0, 3)
}

function hasNonEmptyDefaultValue(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  if (isPlainRecord(value)) return Object.keys(value).length > 0
  return true
}

function dedupeFindings(findings: readonly FlowLintFinding[]): FlowLintFinding[] {
  const seen = new Set<string>()
  const unique: FlowLintFinding[] = []

  for (const finding of findings) {
    const key = `${finding.id}:${finding.actionName ?? ''}:${finding.path ?? ''}:${finding.message}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(finding)
  }

  return unique.sort((left, right) => severityRank(right.severity) - severityRank(left.severity))
}

function severityRank(severity: FlowLintSeverity): number {
  switch (severity) {
    case 'critical':
      return 4
    case 'high':
      return 3
    case 'medium':
      return 2
    case 'low':
      return 1
  }
}

function emptySummary(): FlowLintSummary {
  return {
    totalTriggers: 0,
    totalActions: 0,
    totalConnections: 0,
    totalParameters: 0,
    actionsWithRetryPolicy: 0,
    actionsWithSecureData: 0,
    failureHandlers: 0,
    maxNestedLoopDepth: 0
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}