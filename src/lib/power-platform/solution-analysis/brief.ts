import 'server-only'
import type { SolutionAnalysis } from './types'

/**
 * Builds the prompt brief sent to the model.
 *
 * The previous implementation inlined whole flow definitions and every XML file
 * it could read, which is what drove the 15-minute adaptive timeout and the
 * truncated reports. This sends only deterministic findings, ordered worst
 * first, inside an explicit character budget — so prompt size is a function of
 * how many problems exist, not how large the solution is.
 */

/** Rough characters-per-token ratio for English prose plus identifiers. */
const CHARS_PER_TOKEN = 4

/** Budget for the evidence sections, excluding the fixed instructions. */
const DEFAULT_BUDGET_CHARS = 90_000

interface Section {
  /** Lower sorts first and survives truncation. */
  priority: number
  body: string
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function list(values: string[], limit: number): string {
  if (values.length === 0) return 'none'
  const shown = values.slice(0, limit).join(', ')
  return values.length > limit ? `${shown} (+${values.length - limit} more)` : shown
}

function buildOverview(analysis: SolutionAnalysis): string {
  const { manifest, statistics, inventory } = analysis
  const fileTypes = Object.entries(statistics.filesByType)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([extension, count]) => `${extension}:${count}`)
    .join(', ')

  return `## Solution
- Name: ${manifest.displayName ?? manifest.uniqueName ?? analysis.fileName}
- Unique name: ${manifest.uniqueName ?? 'unknown'}
- Version: ${manifest.version ?? 'unknown'}
- Publisher: ${manifest.publisher ?? 'unknown'}${manifest.publisherPrefix ? ` (prefix ${manifest.publisherPrefix})` : ''}
- Packaging: ${manifest.managed === undefined ? 'unknown' : manifest.managed ? 'managed' : 'unmanaged'}
- Origin: ${analysis.source === 'upload' ? 'uploaded solution export' : 'Dataverse ExportSolution'}
- Archive: ${formatBytes(statistics.archiveBytes)} across ${statistics.totalFiles} files (${fileTypes})

## Component inventory
- Tables: ${list(inventory.entities, 15)}
- Forms: ${inventory.forms} | Views: ${inventory.views}
- Cloud flows: ${list(inventory.flows, 12)}
- Classic workflows: ${list(inventory.classicWorkflows, 8)}
- Canvas apps: ${list(inventory.canvasApps, 8)}
- Model-driven apps: ${list(inventory.modelDrivenApps, 8)}
- Connection references: ${list(inventory.connectionReferences, 10)}
- Custom connectors: ${list(inventory.customConnectors, 8)}
- Security roles: ${list(inventory.securityRoles, 8)}
- Web resources: ${inventory.webResources.length} | Plugin assemblies: ${inventory.pluginAssemblies.length}
- Environment variables: ${inventory.environmentVariables.length}`
}

function buildSecuritySection(analysis: SolutionAnalysis): Section | null {
  if (analysis.security.length === 0) {
    return {
      priority: 0,
      body: '## Security scan\nNo exposed secrets, weak secret storage, insecure endpoints, or connection portability problems were detected by the deterministic scan.',
    }
  }

  const order = { critical: 0, high: 1, medium: 2, low: 3 } as const
  const sorted = [...analysis.security].sort((a, b) => order[a.severity] - order[b.severity])
  const lines = sorted
    .slice(0, 60)
    .map(
      (finding) =>
        `- [${finding.severity.toUpperCase()}] ${finding.category} — ${finding.subject} in ${finding.file}: ${finding.detail}${finding.preview ? ` Evidence: ${finding.preview}.` : ''}`,
    )

  const omitted = sorted.length - Math.min(sorted.length, 60)
  return {
    priority: 0,
    body: `## Security scan (deterministic, ${analysis.security.length} finding(s))
${lines.join('\n')}${omitted > 0 ? `\n- (+${omitted} further findings omitted)` : ''}`,
  }
}

function buildEnvironmentVariableSection(analysis: SolutionAnalysis): Section | null {
  const variables = analysis.inventory.environmentVariables
  if (variables.length === 0) return null

  const lines = variables
    .slice(0, 25)
    .map(
      (variable) =>
        `- ${variable.schemaName}: ${variable.displayName || '[no display name]'} — ${variable.isSecret ? 'secret store' : 'plain text'}${variable.isRequired ? ', required' : ''}${variable.hasDefaultValue ? ', has default value' : ''}${variable.description ? '' : ', no description'}`,
    )

  return {
    priority: 2,
    body: `## Environment variables (${variables.length})
${lines.join('\n')}${variables.length > 25 ? `\n- (+${variables.length - 25} more)` : ''}`,
  }
}

function buildFlowSection(analysis: SolutionAnalysis): Section | null {
  if (analysis.flowLint.length === 0) {
    return {
      priority: 3,
      body: '## Cloud flow lint\nNo cloud flow definitions were present in this export.',
    }
  }

  const blocks = analysis.flowLint
    .filter((entry) => entry.summary.total > 0)
    .slice(0, 25)
    .map((entry) => {
      const findings = entry.findings
        .map(
          (finding) =>
            `  - [${finding.severity.toUpperCase()}] ${finding.rule}${finding.path ? ` @ ${finding.path}` : ''}: ${finding.message}`,
        )
        .join('\n')
      return `- ${entry.flowName} (${entry.summary.critical} critical, ${entry.summary.high} high, ${entry.summary.total} total)\n${findings}`
    })

  const clean = analysis.flowLint.filter((entry) => entry.summary.total === 0)
  const cleanNote =
    clean.length > 0 ? `\n\nFlows with no lint findings: ${list(clean.map((entry) => entry.flowName), 15)}` : ''

  if (blocks.length === 0) {
    return {
      priority: 3,
      body: `## Cloud flow lint (${analysis.flowLint.length} flow(s))\nAll linted flows passed the deterministic checks.${cleanNote}`,
    }
  }

  return {
    priority: 1,
    body: `## Cloud flow lint (${analysis.flowLint.length} flow(s), ${analysis.statistics.flowFindings} finding(s))
${blocks.join('\n')}${cleanNote}`,
  }
}

function buildCanvasSection(analysis: SolutionAnalysis): Section | null {
  if (analysis.canvasApps.length === 0) return null

  const blocks = analysis.canvasApps.map((app) => {
    if (app.error) return `- ${app.name}: could not be analyzed (${app.error})`

    const header = `- ${app.name} — ${app.screens.length} screen(s), ${app.formulasAnalyzed} formula(s) analyzed, ${app.findings.length} finding(s)`
    const details: string[] = []
    if (app.dataSources.length > 0) details.push(`  - Data sources: ${list(app.dataSources, 10)}`)
    if (app.connections.length > 0) details.push(`  - Connections: ${list(app.connections, 10)}`)
    for (const finding of app.findings.slice(0, 12)) {
      details.push(
        `  - [${finding.severity.toUpperCase()}] ${finding.context}: ${finding.message}${finding.sample ? `\n    Formula: ${finding.sample}` : ''}`,
      )
    }
    if (app.goodPractices.length > 0) {
      details.push(`  - Positive signals: ${app.goodPractices.join('; ')}`)
    }
    return [header, ...details].join('\n')
  })

  return {
    priority: 1,
    body: `## Canvas app Power Fx analysis (${analysis.canvasApps.length} app(s), ${analysis.statistics.formulasAnalyzed} formula(s))
${blocks.join('\n')}`,
  }
}

function buildWarningSection(analysis: SolutionAnalysis): Section | null {
  if (analysis.warnings.length === 0) return null
  return {
    priority: 4,
    body: `## Extraction caveats
${analysis.warnings.slice(0, 15).map((warning) => `- ${warning}`).join('\n')}

Treat any component covered by these caveats as unverified rather than clean.`,
  }
}

const INSTRUCTIONS = `--------------------------------
HOW TO ANALYZE
--------------------------------
The findings above are deterministic: they come from parsing the solution, not from inference. Treat them as established fact.

- Do not downgrade or dismiss a CRITICAL or HIGH finding unless the evidence in this brief contradicts it.
- Do not invent components, files, screens, or findings that are not listed above. If you infer something, label it as inferred.
- Reference components by the names given here.
- Where a section reports zero findings, say so plainly rather than speculating about what might be wrong.

--------------------------------
OUTPUT
--------------------------------
Produce a Markdown report with exactly these sections:

# Solution Review – {solution name}

## Summary
Component counts, detected artifact types, and an overall risk score from 1 (clean) to 10 (critical exposure). Justify the score in one sentence.

## Critical Issues
One entry per critical or high finding. For each: severity, component name, what is wrong, and the specific remediation. Omit this section entirely if there are none.

## Security Review
Secrets, credential handling, endpoint security, and connection portability across environments.

## Performance Review
Flow efficiency (loops, concurrency, retry policies) and Canvas App formula delegation and query patterns.

## Maintainability & Best Practices
Naming, missing descriptions, unused or duplicated artifacts, error handling gaps, and ALM readiness.

## Prioritized Fix List
Phase 1 (critical/security), Phase 2 (performance/reliability), Phase 3 (refactoring). Each item names the component and the concrete change.`

/**
 * Renders the analysis into a compact brief for the model.
 *
 * @param analysis Deterministic analysis result.
 * @param budgetChars Character ceiling for the evidence sections.
 * @returns The brief and its approximate token count.
 */
export function buildAnalysisBrief(
  analysis: SolutionAnalysis,
  budgetChars: number = DEFAULT_BUDGET_CHARS,
): { brief: string; approximateTokens: number; truncated: boolean } {
  const overview = buildOverview(analysis)

  const sections = [
    buildSecuritySection(analysis),
    buildFlowSection(analysis),
    buildCanvasSection(analysis),
    buildEnvironmentVariableSection(analysis),
    buildWarningSection(analysis),
  ].filter((section): section is Section => section !== null)

  sections.sort((a, b) => a.priority - b.priority)

  const included: string[] = []
  let remaining = budgetChars - overview.length
  let truncated = false

  for (const section of sections) {
    if (section.body.length <= remaining) {
      included.push(section.body)
      remaining -= section.body.length
      continue
    }
    if (remaining > 2_000) {
      included.push(`${section.body.slice(0, remaining - 200)}\n\n(section truncated to fit the analysis budget)`)
      remaining = 0
    }
    truncated = true
  }

  const brief = [overview, ...included, INSTRUCTIONS].join('\n\n')

  return {
    brief,
    approximateTokens: Math.ceil(brief.length / CHARS_PER_TOKEN),
    truncated,
  }
}
