import 'server-only'
import { lintFlowDefinition } from '../flowLinter'
import { classifyEnvironmentLiteral, LITERAL_LABELS, redactText, type LiteralKind } from './redact'
import { makeFinding } from './rules'
import type { WorkflowMeta } from './components'
import type {
  AnalysisFinding,
  FindingSeverity,
  FlowLintEntry,
  FlowSummary,
  SolutionExtraction,
} from './types'

/**
 * Cloud flow analysis: lint results from the shared flow linter, mapped onto
 * stable rule IDs, plus package-level rules the linter does not cover
 * (environment-specific literals, unbounded loops, sequential independent
 * calls, unfiltered row triggers).
 */

const MAX_FLOWS_REPORTED = 60
const MAX_FINDINGS_PER_FLOW = 12
const MAX_NODES = 60_000
const MAX_DEPTH = 24

/** Linter rules that `security.ts` already reports with the same evidence. */
const COVERED_BY_SECURITY_SCAN = new Set([
  'security.secret-parameter-default',
  'maintainability.hardcoded-identifier-parameter',
  'alm.embedded-connection-reference',
  'alm.missing-connection-reference-logical-name',
  'security.insecure-trigger-url',
  'security.insecure-action-url',
  'maintainability.hardcoded-url',
])

const LINTER_RULE_MAP: Record<string, string> = {
  'schema.invalid-definition': 'FLW-SCHEMA-001',
  'schema.missing-triggers': 'FLW-SCHEMA-001',
  'schema.invalid-actions': 'FLW-SCHEMA-001',
  'schema.runafter-unknown-action': 'FLW-SCHEMA-001',
  'schema.runafter-invalid-statuses': 'FLW-SCHEMA-001',
  'schema.runafter-unknown-status': 'FLW-SCHEMA-001',
  'security.request-trigger-review': 'FLW-SEC-001',
  'security.missing-secure-data': 'FLW-SEC-001',
  'reliability.missing-explicit-retry-policy': 'FLW-REL-001',
  'reliability.retry-disabled-external-call': 'FLW-REL-001',
  'reliability.no-explicit-failure-handler': 'FLW-REL-001',
  'performance.high-foreach-concurrency': 'FLW-PERF-001',
  'performance.nested-foreach': 'FLW-PERF-001',
}

type Json = Record<string, unknown>

function asRecord(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function flowNameFrom(parsed: unknown, path: string): string {
  const root = asRecord(parsed)
  const properties = asRecord(root?.properties)
  for (const candidate of [properties?.displayName, root?.displayName, root?.name]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  // Workflow folders are named `<GUID>/<flow>.json`; the folder is meaningless.
  return (path.split('/').pop() ?? path).replace(/\.json$/i, '')
}

export function isFlowDefinitionPath(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.includes('/workflows/') || lower.includes('workflow') || lower.endsWith('definition.json')
}

function definitionOf(parsed: unknown): Json | null {
  const root = asRecord(parsed)
  if (!root) return null
  const properties = asRecord(root.properties)
  return asRecord(properties?.definition) ?? asRecord(root.definition) ?? root
}

function flatActions(actions: unknown, out: Map<string, Json> = new Map(), depth = 0): Map<string, Json> {
  const record = asRecord(actions)
  if (!record || depth > MAX_DEPTH) return out
  for (const [name, value] of Object.entries(record)) {
    const action = asRecord(value)
    if (!action || out.size > MAX_NODES) continue
    out.set(name, action)
    flatActions(action.actions, out, depth + 1)
    flatActions(asRecord(action.else)?.actions, out, depth + 1)
    flatActions(asRecord(action.default)?.actions, out, depth + 1)
    for (const branch of Object.values(asRecord(action.cases) ?? {})) flatActions(asRecord(branch)?.actions, out, depth + 1)
  }
  return out
}

/** Collects literal strings from action and trigger inputs, skipping run metadata. */
function collectLiterals(value: unknown, counts: Map<LiteralKind, number>, state: { nodes: number }, depth = 0): void {
  if (depth > MAX_DEPTH || state.nodes > MAX_NODES) return
  state.nodes += 1
  if (typeof value === 'string') {
    // Expressions resolve at run time and are not literals.
    if (value.startsWith('@') || value.length > 2048) return
    const kind = classifyEnvironmentLiteral(value)
    if (kind) counts.set(kind, (counts.get(kind) ?? 0) + 1)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectLiterals(item, counts, state, depth + 1)
    return
  }
  const record = asRecord(value)
  if (!record) return
  for (const [key, child] of Object.entries(record)) {
    if (key === 'metadata' || key === 'operationMetadataId' || key === '$schema' || key === 'contentVersion') continue
    collectLiterals(child, counts, state, depth + 1)
  }
}

const LIST_OPERATION = /(?:list|get)(?:records|items|rows)/i
const PRODUCER_REFERENCE = /(?:body|outputs)\('([^']{1,128})'\)/

function parameterKeys(action: Json): string[] {
  return Object.keys(asRecord(asRecord(action.inputs)?.parameters) ?? {}).map((key) => key.toLowerCase())
}

function operationId(action: Json): string {
  const host = asRecord(asRecord(action.inputs)?.host)
  return typeof host?.operationId === 'string' ? host.operationId : ''
}

function connectorNames(root: unknown): string[] {
  const properties = asRecord(asRecord(root)?.properties)
  const references = asRecord(properties?.connectionReferences) ?? asRecord(asRecord(root)?.connectionReferences) ?? {}
  const names: string[] = []
  for (const value of Object.values(references)) {
    const api = asRecord(asRecord(value)?.api)
    if (typeof api?.name === 'string') names.push(api.name.replace(/^shared_/i, ''))
  }
  return [...new Set(names)].sort()
}

function referenceLogicalNames(root: unknown): string[] {
  const properties = asRecord(asRecord(root)?.properties)
  const references = asRecord(properties?.connectionReferences) ?? asRecord(asRecord(root)?.connectionReferences) ?? {}
  const names: string[] = []
  for (const value of Object.values(references)) {
    const connection = asRecord(asRecord(value)?.connection)
    if (typeof connection?.connectionReferenceLogicalName === 'string') names.push(connection.connectionReferenceLogicalName)
  }
  return names
}

export interface FlowAnalysisResult {
  flows: FlowSummary[]
  flowLint: FlowLintEntry[]
  findings: AnalysisFinding[]
  /** Connection reference logical name to the flows that use it. */
  connectionUsage: Map<string, string[]>
  totalLintFindings: number
  /** Raw definition text per flow name, for environment variable reference matching. */
  referenceText: Map<string, string>
}

const STATE_LABELS: Record<string, string> = { '0': 'Draft', '1': 'Activated', '2': 'Suspended' }

export function analyzeFlows(extraction: SolutionExtraction, workflows: WorkflowMeta[]): FlowAnalysisResult {
  const flows: FlowSummary[] = []
  const flowLint: FlowLintEntry[] = []
  const findings: AnalysisFinding[] = []
  const connectionUsage = new Map<string, string[]>()
  const referenceText = new Map<string, string>()
  let totalLintFindings = 0

  for (const [path, content] of Object.entries(extraction.json.contents)) {
    if (!isFlowDefinitionPath(path)) continue
    const parsed = safeJsonParse(content)
    if (!parsed || typeof parsed !== 'object') continue
    const definition = definitionOf(parsed)
    if (!definition || (!definition.triggers && !definition.actions)) continue

    const name = flowNameFrom(parsed, path)
    const lint = lintFlowDefinition(parsed)
    totalLintFindings += lint.findings.length
    const where = { component: name }
    const before = findings.length

    flowLint.push({
      fileName: path,
      flowName: name,
      summary: {
        total: lint.findings.length,
        critical: lint.findings.filter((finding) => finding.severity === 'critical').length,
        high: lint.findings.filter((finding) => finding.severity === 'high').length,
        medium: lint.findings.filter((finding) => finding.severity === 'medium').length,
        low: lint.findings.filter((finding) => finding.severity === 'low').length,
      },
      findings: lint.findings.slice(0, MAX_FINDINGS_PER_FLOW).map((finding) => ({
        severity: finding.severity as FindingSeverity,
        rule: finding.id,
        // Linter messages can quote a URL from the definition. Environment-specific values stay out of the report.
        message: redactText(`${finding.message} ${finding.recommendation}`.trim()),
        path: finding.actionName ?? finding.path,
      })),
    })

    for (const finding of lint.findings) {
      const ruleId = LINTER_RULE_MAP[finding.id]
      if (!ruleId || COVERED_BY_SECURITY_SCAN.has(finding.id)) continue
      findings.push(makeFinding(ruleId, { ...where, property: finding.actionName ?? finding.path }, {
        severity: finding.severity as FindingSeverity,
        explanation: redactText(finding.message),
        recommendation: redactText(finding.recommendation),
        evidence: finding.id,
      }))
    }

    // Package-level rules on top of the linter.
    const actions = flatActions(definition.actions)
    const triggers = asRecord(definition.triggers) ?? {}

    for (const [actionName, action] of actions) {
      const items = typeof action.foreach === 'string' ? action.foreach : ''
      if (action.type !== 'Foreach' || !items) continue
      const producer = PRODUCER_REFERENCE.exec(items.slice(0, 2_000))?.[1]
      const source = producer ? actions.get(producer) : undefined
      if (source && LIST_OPERATION.test(operationId(source))) {
        const keys = parameterKeys(source)
        const bounded = keys.some((key) => key === '$top' || key === 'top' || key === '$filter' || key === 'filterquery' || key === '$skip')
        if (!bounded) {
          findings.push(makeFinding('FLW-PERF-002', { ...where, property: actionName }, {
            evidence: `Apply to each reads ${producer} with no Top Count or filter`,
          }))
        }
      }
    }

    let sequentialPairs = 0
    const topLevelActions = asRecord(definition.actions) ?? {}
    for (const action of Object.values(topLevelActions)) {
      const current = asRecord(action)
      const runAfter = asRecord(current?.runAfter) ?? {}
      const previous = Object.keys(runAfter)
      if (!current || previous.length !== 1) continue
      const prior = asRecord(topLevelActions[previous[0]])
      const callType = (candidate: Json | null) => candidate?.type === 'OpenApiConnection' || candidate?.type === 'ApiConnection' || candidate?.type === 'Http'
      if (!prior || !callType(prior) || !callType(current)) continue
      const text = JSON.stringify(current.inputs ?? {})
      if (!text.includes(`'${previous[0]}'`) && !text.includes(`"${previous[0]}"`)) sequentialPairs += 1
    }
    if (sequentialPairs >= 2) {
      findings.push(makeFinding('FLW-PERF-003', where, { evidence: `${sequentialPairs} sequential action pair(s) do not use each other's output` }))
    }

    for (const [triggerName, trigger] of Object.entries(triggers)) {
      const record = asRecord(trigger)
      if (record?.type !== 'OpenApiConnectionNotification' && record?.type !== 'OpenApiConnectionWebhook') continue
      const keys = parameterKeys(record)
      const filtered = keys.some((key) => key.includes('filterexpression') || key.includes('filteringattributes') || key.includes('filter'))
      if (/subscribewebhooktrigger|onnewitems|onupdated|onchanged|rowchange/i.test(operationId(record)) && !filtered && !record.conditions) {
        findings.push(makeFinding('FLW-PERF-004', { ...where, property: triggerName }))
      }
    }

    const literals = new Map<LiteralKind, number>()
    collectLiterals({ triggers: definition.triggers, actions: definition.actions, parameters: definition.parameters }, literals, { nodes: 0 })
    const literalParts = [...literals.entries()].filter(([kind]) => kind !== 'insecure-url').map(([kind, count]) => `${count} ${LITERAL_LABELS[kind]}`)
    if (literalParts.length > 0) findings.push(makeFinding('ENV-006', where, { evidence: `${literalParts.join(', ')} literal(s)` }))

    // Summary.
    const meta = workflows.find((workflow) => workflow.name === name || (workflow.jsonFileName && path.endsWith(workflow.jsonFileName.replace(/^\//, ''))))
    const hasHttp = [...actions.values()].some((action) => action.type === 'Http' || action.type === 'HttpWebhook')
    const loops = [...actions.values()].filter((action) => action.type === 'Foreach' || action.type === 'Until').length
    const connectors = connectorNames(parsed)
    const logical = referenceLogicalNames(parsed)
    for (const reference of logical) connectionUsage.set(reference, [...(connectionUsage.get(reference) ?? []), name])
    flows.push({
      name,
      fileName: path,
      state: meta?.stateCode ? STATE_LABELS[meta.stateCode] ?? `State ${meta.stateCode}` : undefined,
      triggerTypes: Object.values(triggers).map((trigger) => {
        const record = asRecord(trigger)
        return [record?.type, record?.kind].filter((part): part is string => typeof part === 'string').join('/') || 'Unknown'
      }).sort(),
      connectors,
      actionCount: lint.summary.totalActions,
      hasHttpAction: hasHttp,
      loopCount: loops,
      maxLoopDepth: lint.summary.maxNestedLoopDepth,
      failureHandlers: lint.summary.failureHandlers,
      findingCount: lint.findings.length + (findings.length - before),
    })
    referenceText.set(name, content.slice(0, 500_000))
  }

  flowLint.sort((a, b) =>
    b.summary.critical - a.summary.critical || b.summary.high - a.summary.high || b.summary.total - a.summary.total,
  )
  flows.sort((a, b) => a.name.localeCompare(b.name))

  return {
    flows,
    flowLint: flowLint.slice(0, MAX_FLOWS_REPORTED),
    findings,
    connectionUsage,
    totalLintFindings,
    referenceText,
  }
}
