import 'server-only'
import { analyzeCanvasApps } from './canvas-rules'
import {
  buildInventory,
  canvasAppKey,
  parseCanvasAppMetadata,
  parseManifest,
  parseMissingDependencies,
  parseConnectionReferences,
  parseWorkflowMetadata,
} from './components'
import {
  analyzeEnvironmentVariables,
  attachReferences,
  mergeEnvironmentVariables,
  schemaNamesIn,
  variableSearchTerms,
  type LiveEnvironmentVariable,
} from './envvars'
import { countDuplicates, extractSolution } from './extract'
import { analyzeFlows } from './flow-analysis'
import { publishFindings } from './publish'
import { buildHealth, buildRecommendations } from './recommendations'
import { ANALYZER_VERSION, finalizeFindings, makeFinding, RULE_SET_VERSION, STUDIO_VERSIONS } from './rules'
import { scanSecurity } from './security'
import type {
  AnalysisFinding,
  AnalysisStatistics,
  CanvasAppSummary,
  ConnectionReferenceSummary,
  CoverageEntry,
  DependencyEntry,
  FindingCategory,
  LiveMetadata,
  SecurityFinding,
  SolutionAnalysis,
  SolutionExtraction,
  SolutionSource,
} from './types'

/**
 * Deterministic analysis of a Power Platform solution.
 *
 * One analyzer serves both entry points (a Dataverse export and a user upload),
 * so a solution produces the same report either way. Dataverse metadata read
 * for the selected environment (`live`) adds the facts a package cannot carry:
 * publish times, current environment variable values, bound connections and
 * dependencies. No AI is involved here.
 */

export interface AnalyzeOptions {
  source: SolutionSource
  fileName: string
  live?: LiveMetadata
  liveEnvironmentVariables?: LiveEnvironmentVariable[]
  liveConnectionReferences?: ConnectionReferenceSummary[]
  /** Why no package was analyzed (metadata-only runs). Shown in the coverage table. */
  packageSkippedReason?: string
  /** Fixed clock for reproducible output in tests. */
  now?: Date
}

const ANALYZED_PACKAGE_CATEGORIES: FindingCategory[] = [
  'formula', 'delegation', 'theme', 'accessibility', 'performance', 'environment', 'connections', 'flows', 'security', 'alm', 'engine',
]
const ANALYZED_METADATA_CATEGORIES: FindingCategory[] = ['environment', 'connections', 'alm', 'publishing']

function projectSecurity(finding: SecurityFinding): AnalysisFinding {
  const where = { file: finding.file, property: finding.subject }
  if (finding.category === 'insecure-endpoint') return makeFinding('SEC-002', where)
  if (finding.category === 'connection-configuration') {
    return makeFinding('CONN-004', where, { severity: finding.severity, explanation: finding.detail })
  }
  if (finding.category === 'hardcoded-credential') {
    return makeFinding('ENV-006', where, { severity: finding.severity, explanation: finding.detail, evidence: 'identifier literal (value not shown)' })
  }
  return makeFinding('SEC-001', where, {
    severity: finding.severity,
    explanation: finding.detail,
    ...(finding.preview ? { evidence: finding.preview } : {}),
  })
}

function mergeConnectionReferences(
  packageRefs: ConnectionReferenceSummary[],
  live: ConnectionReferenceSummary[] | undefined,
  usage: Map<string, string[]>,
  customConnectors: string[],
  flowsWithHttp: Set<string>,
): ConnectionReferenceSummary[] {
  const merged = new Map<string, ConnectionReferenceSummary>()
  for (const reference of packageRefs) merged.set(reference.logicalName.toLowerCase(), { ...reference })
  for (const reference of live ?? []) {
    const key = reference.logicalName.toLowerCase()
    const existing = merged.get(key)
    merged.set(key, {
      ...(existing ?? reference),
      ...reference,
      usedBy: existing?.usedBy ?? [],
      sources: [...new Set([...(existing?.sources ?? []), 'dataverse' as const])],
    })
  }
  const custom = new Set(customConnectors.map((name) => name.toLowerCase()))
  for (const reference of merged.values()) {
    reference.usedBy = [...new Set([...(reference.usedBy ?? []), ...(usage.get(reference.logicalName) ?? [])])].sort()
    const connector = reference.connector?.toLowerCase() ?? ''
    if (connector.includes('http')) reference.connectorKind = 'http'
    else if ([...custom].some((name) => name.length > 2 && connector.includes(name))) reference.connectorKind = 'custom'
    else if (reference.connector) reference.connectorKind = 'standard'
    if (reference.usedBy.some((flow) => flowsWithHttp.has(flow)) && reference.connectorKind === 'unknown') reference.connectorKind = 'http'
  }
  return [...merged.values()].sort((a, b) => a.logicalName.localeCompare(b.logicalName))
}

function dependencyFindings(dependencies: DependencyEntry[], origin: string): AnalysisFinding[] {
  return dependencies.slice(0, 50).map((dependency) =>
    makeFinding('ALM-001', { component: dependency.requiredComponent }, {
      evidence: `${dependency.dependentComponent ? `needed by ${dependency.dependentComponent}; ` : ''}reported by ${origin}`,
    }))
}

/**
 * Runs the full deterministic analysis over a solution archive.
 *
 * @param buffer Raw `.zip` bytes.
 * @param options Provenance and optional Dataverse metadata.
 * @throws When the buffer is not a readable solution archive.
 */
export function analyzeSolution(buffer: Buffer, options: AnalyzeOptions): SolutionAnalysis {
  return analyzeExtraction(extractSolution(buffer), options)
}

/** Runs the analysis over an extraction. Metadata-only runs pass {@link emptyExtraction}. */
export function analyzeExtraction(extraction: SolutionExtraction, options: AnalyzeOptions): SolutionAnalysis {
  const metadataOnly = options.source === 'dataverse-metadata'
  const manifest = parseManifest(extraction)
  const inventory = buildInventory(extraction)
  const live = options.live
  const workflows = parseWorkflowMetadata(extraction)

  const packageVariables = inventory.environmentVariables
  const watchTerms = variableSearchTerms(packageVariables)
  const canvas = analyzeCanvasApps(extraction.canvasArchives, { watchTerms })
  const flowResult = analyzeFlows(extraction, workflows)
  const security = scanSecurity(extraction)

  // Attach engine and publish facts from the package metadata and Dataverse.
  const packageMeta = parseCanvasAppMetadata(extraction)
  const apps: CanvasAppSummary[] = canvas.apps.map((app) => {
    const key = canvasAppKey(app.path)
    const meta = packageMeta.get(key)
    const liveApp = live?.canvasApps.find((candidate) => candidate.name.toLowerCase() === key)
    const engine = { ...app.engine, sources: [...app.engine.sources] }
    for (const source of [meta?.engine, liveApp?.engine]) {
      if (!source) continue
      engine.createdByClientVersion = source.createdByClientVersion ?? engine.createdByClientVersion
      engine.minClientVersion = source.minClientVersion ?? engine.minClientVersion
      engine.appVersion = source.appVersion ?? engine.appVersion
      engine.sources.push(...source.sources)
    }
    engine.sources = [...new Set(engine.sources)]
    return {
      ...app,
      displayName: liveApp?.displayName ?? meta?.displayName ?? app.displayName,
      engine,
      publish: liveApp?.publish,
    }
  })

  // Environment variables: package definitions plus live values, then references.
  const variables = mergeEnvironmentVariables(packageVariables, options.liveEnvironmentVariables)
  const flowSchemaNames = new Map<string, Set<string>>()
  const schemaSet = new Set(variables.map((variable) => variable.schemaName.toLowerCase()))
  for (const [flow, text] of flowResult.referenceText) flowSchemaNames.set(flow, schemaNamesIn(text, schemaSet))
  attachReferences(variables, canvas.referencedTerms, flowSchemaNames)
  inventory.environmentVariables = variables

  const connectionReferences = mergeConnectionReferences(
    parseConnectionReferences(extraction),
    options.liveConnectionReferences,
    flowResult.connectionUsage,
    inventory.customConnectors,
    new Set(flowResult.flows.filter((flow) => flow.hasHttpAction).map((flow) => flow.name)),
  )

  const findings: AnalysisFinding[] = [
    ...canvas.findings,
    ...flowResult.findings,
    ...security.map(projectSecurity),
    ...analyzeEnvironmentVariables(variables, {
      appsSearched: apps.length,
      flowsSearched: flowResult.flows.length,
      liveRead: Boolean(options.liveEnvironmentVariables),
    }),
  ]

  for (const reference of connectionReferences) {
    const where = { component: `Connection reference ${reference.logicalName}` }
    if (reference.sources.includes('dataverse')) {
      if (reference.hasConnection === false) findings.push(makeFinding('CONN-001', where))
      if (reference.active === false) findings.push(makeFinding('CONN-002', where))
    }
  }
  for (const flow of flowResult.flows) {
    if (flow.hasHttpAction) findings.push(makeFinding('CONN-003', { component: flow.name }, { evidence: 'HTTP action' }))
  }

  const dependencies = live ? live.dependencies : parseMissingDependencies(extraction)
  findings.push(...dependencyFindings(dependencies, live ? 'Dataverse RetrieveMissingDependencies' : 'solution.xml'))
  const managed = live?.solution.isManaged ?? manifest.managed
  if (managed === false) findings.push(makeFinding('ALM-002', { component: manifest.uniqueName ?? live?.solution.uniqueName }))
  if (live && ((live.solution.patchCount ?? 0) > 0 || live.solution.hasStagedUpgrade)) {
    findings.push(makeFinding('ALM-003', { component: live.solution.uniqueName }, {
      evidence: `${live.solution.patchCount ?? 0} patch(es)${live.solution.hasStagedUpgrade ? ', staged upgrade pending' : ''}`,
    }))
  }
  if (live) findings.push(...publishFindings(live))

  const finalized = finalizeFindings(findings)

  const analyzed = new Set<FindingCategory>(metadataOnly ? ANALYZED_METADATA_CATEGORIES : ANALYZED_PACKAGE_CATEGORIES)
  if (live) analyzed.add('publishing')

  const count = (severity: 'critical' | 'high') =>
    finalized.findings.filter((finding) => finding.severity === severity).reduce((sum, finding) => sum + finding.occurrences, 0)

  const statistics: AnalysisStatistics = {
    archiveBytes: extraction.archiveBytes,
    totalFiles: extraction.totalFiles,
    totalDirectories: extraction.directories.length,
    filesByType: extraction.filesByType,
    duplicateFilesSkipped: countDuplicates(extraction),
    canvasAppsAnalyzed: apps.length,
    formulasAnalyzed: apps.reduce((total, app) => total + app.formulasAnalyzed, 0),
    flowsLinted: flowResult.flowLint.length,
    flowFindings: flowResult.totalLintFindings,
    securityFindings: security.length,
    criticalFindings: count('critical'),
    highFindings: count('high'),
    totalFindings: finalized.findings.length,
    findingsOmitted: finalized.omitted,
  }

  const warnings = [...extraction.warnings]
  for (const app of apps) {
    if (app.error) warnings.push(`Canvas App ${app.path} could not be analyzed: ${app.error}`)
    else if (app.partial) warnings.push(`Canvas App ${app.name} was only partly analyzed: ${app.partial}`)
  }
  if (finalized.omitted > 0) warnings.push(`${finalized.omitted} finding(s) were omitted to keep the report bounded. Counts by rule remain accurate in the recommendations.`)

  const coverage: CoverageEntry[] = [
    {
      area: 'Solution package',
      status: metadataOnly ? 'skipped' : extraction.partial ? 'partial' : 'analyzed',
      detail: metadataOnly
        ? (options.packageSkippedReason ?? 'No package was exported, so formulas, themes, flows and package contents were not analyzed.')
        : extraction.partial
          ? 'Some entries were skipped because of size or safety limits. See the warnings.'
          : `${extraction.totalFiles.toLocaleString('en-US')} files read.`,
    },
    {
      area: 'Canvas app formulas, themes and engine fields',
      status: metadataOnly ? 'skipped' : apps.length === 0 ? 'skipped' : apps.some((app) => app.error || app.partial) ? 'partial' : 'analyzed',
      detail: metadataOnly
        ? 'Requires the solution package. Engine and publish fields from Dataverse are shown where they were read.'
        : apps.length === 0
          ? 'The package contains no canvas apps.'
          : `${apps.length} app(s), ${statistics.formulasAnalyzed.toLocaleString('en-US')} formula(s). Findings from heuristic rules are labeled with their confidence.`,
    },
    {
      area: 'Cloud flows',
      status: flowResult.flows.length === 0 ? 'skipped' : 'analyzed',
      detail: metadataOnly
        ? 'Flow definitions need the package. Flow state and modified time are shown from Dataverse.'
        : flowResult.flows.length === 0 ? 'No flow definitions were found in the package.' : `${flowResult.flows.length} flow definition(s) read from the package.`,
    },
    {
      area: 'Power Apps version',
      status: 'analyzed',
      detail: `Version fields are shown as stored. Microsoft Learn does not publish a "current" document or client version (${STUDIO_VERSIONS}), so no app is called old by number. Compare against the released versions page.`,
    },
    {
      area: 'Dark mode',
      status: 'unavailable',
      detail: 'Microsoft Learn does not document a dark-mode setting for canvas apps, so it was not assessed.',
    },
    {
      area: 'Custom pages',
      status: 'unavailable',
      detail: 'Custom pages are not separately identified in the package or the tables read, so they are not listed apart from canvas apps.',
    },
    {
      area: 'Web resource publish time',
      status: 'unavailable',
      detail: 'Dataverse documents a modified time for web resources but no published time, so publish state is not compared.',
    },
    {
      area: 'Power Apps checker',
      status: 'skipped',
      detail: 'The optional checker service (which uploads the package to a Microsoft service) is not part of this analysis. It is a documented possible follow-up.',
    },
  ]
  if (live) {
    for (const section of live.sections) {
      coverage.push({
        area: `Dataverse: ${section.name}`,
        status: section.status === 'ok' ? (section.truncated ? 'partial' : 'analyzed') : section.status === 'failed' ? 'unavailable' : 'skipped',
        detail: section.detail ?? (section.status === 'ok' ? 'Read successfully.' : 'Not read.'),
      })
    }
  } else {
    coverage.push({
      area: 'Dataverse metadata',
      status: 'skipped',
      detail: 'This analysis used an uploaded package only, so publish times, current environment variable values and connection bindings were not read.',
    })
  }

  return {
    source: options.source,
    fileName: options.fileName,
    manifest,
    inventory,
    flowLint: flowResult.flowLint,
    canvasApps: apps,
    security,
    statistics,
    warnings,
    analyzer: { version: ANALYZER_VERSION, ruleSetVersion: RULE_SET_VERSION, generatedAt: (options.now ?? new Date()).toISOString() },
    findings: finalized.findings,
    flows: flowResult.flows,
    connectionReferences,
    live,
    coverage,
    recommendations: buildRecommendations(finalized.findings),
    health: buildHealth(finalized.findings, analyzed),
  }
}
