import 'server-only'
import { lintFlowDefinition } from '../flowLinter'
import { analyzeCanvasApps } from './canvas-app'
import { buildInventory, parseManifest } from './components'
import { countDuplicates, extractSolution } from './extract'
import { scanSecurity } from './security'
import type {
  AnalysisStatistics,
  FindingSeverity,
  FlowLintEntry,
  SolutionAnalysis,
  SolutionSource,
} from './types'

/**
 * Deterministic analysis of a Power Platform solution export.
 *
 * This is the single analyzer behind both entry points — a Dataverse
 * `ExportSolution` download and a user upload — so a solution produces the same
 * report either way. No AI is involved here; the model runs afterwards on the
 * brief this produces.
 */

/** Keep the report bounded regardless of solution size. */
const MAX_FLOWS_REPORTED = 60
const MAX_FINDINGS_PER_FLOW = 12

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function flowNameFrom(parsed: unknown, path: string): string {
  const root = parsed as Record<string, unknown> | null
  const properties = root?.properties as Record<string, unknown> | undefined
  const candidates = [properties?.displayName, root?.displayName, root?.name]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  // Workflow folders are named `<GUID>/<flow>.json`; the folder is meaningless.
  const parts = path.split('/')
  return (parts.pop() ?? path).replace(/\.json$/i, '')
}

/** Lints every cloud flow definition found in the solution. */
function lintFlows(
  jsonContents: Record<string, string>,
): { entries: FlowLintEntry[]; totalFindings: number } {
  const entries: FlowLintEntry[] = []
  let totalFindings = 0

  for (const [path, content] of Object.entries(jsonContents)) {
    const lower = path.toLowerCase()
    const looksLikeFlow =
      lower.includes('/workflows/') || lower.includes('workflow') || lower.endsWith('definition.json')
    if (!looksLikeFlow) continue

    const parsed = safeJsonParse(content)
    if (!parsed || typeof parsed !== 'object') continue

    const root = parsed as Record<string, unknown>
    const properties = root.properties as Record<string, unknown> | undefined
    const definition =
      (properties?.definition as Record<string, unknown> | undefined) ??
      (root.definition as Record<string, unknown> | undefined) ??
      root
    if (!definition.triggers && !definition.actions) continue

    const result = lintFlowDefinition(parsed)
    const findings = result.findings

    totalFindings += findings.length
    entries.push({
      fileName: path,
      flowName: flowNameFrom(parsed, path),
      summary: {
        total: findings.length,
        critical: findings.filter((finding) => finding.severity === 'critical').length,
        high: findings.filter((finding) => finding.severity === 'high').length,
        medium: findings.filter((finding) => finding.severity === 'medium').length,
        low: findings.filter((finding) => finding.severity === 'low').length,
      },
      findings: findings.slice(0, MAX_FINDINGS_PER_FLOW).map((finding) => ({
        severity: finding.severity as FindingSeverity,
        rule: finding.id,
        message: `${finding.message} ${finding.recommendation}`.trim(),
        path: finding.actionName ?? finding.path,
      })),
    })
  }

  // Worst flows first, so truncation drops the least interesting ones.
  entries.sort(
    (a, b) =>
      b.summary.critical - a.summary.critical ||
      b.summary.high - a.summary.high ||
      b.summary.total - a.summary.total,
  )

  return { entries: entries.slice(0, MAX_FLOWS_REPORTED), totalFindings }
}

/**
 * Runs the full deterministic analysis over a solution archive.
 *
 * @param buffer Raw `.zip` bytes.
 * @param options Provenance used for reporting.
 * @throws When the buffer is not a readable solution archive.
 */
export function analyzeSolution(
  buffer: Buffer,
  options: { source: SolutionSource; fileName: string },
): SolutionAnalysis {
  const extraction = extractSolution(buffer)
  const manifest = parseManifest(extraction)
  const inventory = buildInventory(extraction)
  const canvasApps = analyzeCanvasApps(extraction.canvasArchives)
  const security = scanSecurity(extraction, inventory.environmentVariables)
  const { entries: flowLint, totalFindings: flowFindings } = lintFlows(extraction.json.contents)

  const canvasFindings = canvasApps.flatMap((app) => app.findings)
  const criticalFindings =
    security.filter((finding) => finding.severity === 'critical').length +
    canvasFindings.filter((finding) => finding.severity === 'critical').length +
    flowLint.reduce((total, entry) => total + entry.summary.critical, 0)
  const highFindings =
    security.filter((finding) => finding.severity === 'high').length +
    canvasFindings.filter((finding) => finding.severity === 'high').length +
    flowLint.reduce((total, entry) => total + entry.summary.high, 0)

  const statistics: AnalysisStatistics = {
    archiveBytes: extraction.archiveBytes,
    totalFiles: extraction.totalFiles,
    totalDirectories: extraction.directories.length,
    filesByType: extraction.filesByType,
    duplicateFilesSkipped: countDuplicates(extraction),
    canvasAppsAnalyzed: canvasApps.length,
    formulasAnalyzed: canvasApps.reduce((total, app) => total + app.formulasAnalyzed, 0),
    flowsLinted: flowLint.length,
    flowFindings,
    securityFindings: security.length,
    criticalFindings,
    highFindings,
  }

  const warnings = [...extraction.warnings]
  for (const app of canvasApps) {
    if (app.error) warnings.push(`Canvas App ${app.path} could not be analyzed: ${app.error}`)
  }

  return {
    source: options.source,
    fileName: options.fileName,
    manifest,
    inventory,
    flowLint,
    canvasApps,
    security,
    statistics,
    warnings,
  }
}
