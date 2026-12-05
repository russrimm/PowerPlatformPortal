import { parseReportBlocks, reportPlainText, type AnalysisReport, type ReportBlock, type ReportSection } from './report'
import type {
  AnalysisFinding,
  CanvasAppSummary,
  FindingSeverity,
  SolutionAnalysis,
  SolutionAnalysisResponse,
} from './types'

/**
 * Builds the one report structure that every export is made from: the PDF, the
 * Markdown and HTML downloads, and the on-screen sections that mirror them.
 *
 * Rules for everything in here:
 *  - every value comes from the analysis (nothing is computed from guesses);
 *  - a missing value is written as "not available" or "could not be read",
 *    never as zero or an empty success;
 *  - solution content (names, formulas, evidence) is plain text. The Markdown
 *    and HTML writers escape it, and the PDF writer only draws text.
 */

/** Keeps the first two characters of an environment name; the rest is masked. */
export function maskDisplayName(name: string | undefined): string | undefined {
  const text = name?.trim()
  if (!text) return undefined
  return `${[...text].slice(0, 2).join('')}${'\u2022'.repeat(Math.min(6, Math.max(3, text.length - 2)))}`
}

const NOT_AVAILABLE = 'Not available'
const paragraph = (text: string): ReportBlock => ({ type: 'paragraph', text })
const heading = (text: string, level = 3): ReportBlock => ({ type: 'heading', text, level })
const list = (values: string[], empty = 'None reported.'): ReportBlock =>
  values.length
    ? { type: 'list', ordered: false, start: 1, items: values.map((value) => [paragraph(value)]) }
    : paragraph(empty)
const table = (headers: string[], rows: (string | number | undefined | null)[][]): ReportBlock => ({
  type: 'table',
  headers,
  rows: rows.map((row) => row.map((cell) => (cell === undefined || cell === null || cell === '' ? NOT_AVAILABLE : String(cell)))),
})
const facts = (entries: [string, unknown][]): ReportBlock => ({
  type: 'table',
  headers: ['Detail', 'Value'],
  rows: entries.map(([label, value]) => [label, value === undefined || value === null || value === '' ? NOT_AVAILABLE : String(value)]),
})

const yesNo = (value: boolean | undefined, unknown = 'Unknown') => (value === undefined ? unknown : value ? 'Yes' : 'No')
const SEVERITIES: FindingSeverity[] = ['critical', 'high', 'medium', 'low']

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function sourceLabel(analysis: SolutionAnalysis): string {
  if (analysis.source === 'upload') return 'Uploaded ZIP (no Dataverse metadata)'
  if (analysis.source === 'dataverse-metadata') return 'Dataverse metadata only (no package analyzed)'
  return 'Dataverse export (read-only) plus Dataverse metadata'
}

function findingBlocks(finding: AnalysisFinding): ReportBlock[] {
  return [
    heading(`${finding.severity.toUpperCase()}: ${finding.title}`),
    paragraph(finding.explanation),
    paragraph(`Recommendation: ${finding.recommendation}`),
    facts([
      ['Rule', finding.ruleId],
      ['Category', finding.category],
      ['Confidence', `${finding.confidence}${finding.confidence === 'high' ? '' : ' (heuristic or partial evidence)'}`],
      ['Location', finding.locationText || NOT_AVAILABLE],
      ['Evidence', finding.evidence],
      ['Occurrences', finding.occurrences],
      ['Documentation', finding.docUrl],
    ]),
  ]
}

function appBlocks(app: CanvasAppSummary): ReportBlock[] {
  const engine = app.engine
  const publish = app.publish
  const modified =
    publish?.modifiedAfterPublish === undefined
      ? 'Cannot be determined from the data read'
      : publish.modifiedAfterPublish ? 'Yes, saved changes are newer than the last publish' : 'No'
  const blocks: ReportBlock[] = [
    heading(app.displayName ? `${app.name} (${app.displayName})` : app.name),
    ...(app.error ? [paragraph(`This app could not be read: ${app.error}`)] : []),
    ...(app.partial ? [paragraph(`Partial analysis: ${app.partial}`)] : []),
    facts([
      ['Package path', app.path],
      ['Document version (Header.json DocVersion)', engine.docVersion],
      ['Minimum version to load (MinVersionToLoad)', engine.minVersionToLoad],
      ['Structure version (MSAppStructureVersion)', engine.msappStructureVersion],
      ['Originating version (Properties.json OriginatingVersion)', engine.originatingVersion],
      ['Last saved in the package (LastSavedDateTimeUTC)', engine.lastSavedUtc],
      ['Created by client version (canvasapp.createdbyclientversion)', engine.createdByClientVersion],
      ['Client version field (canvasapp.minclientversion)', engine.minClientVersion],
      ['App version (canvasapp.appversion)', engine.appVersion],
      ['Version sources', engine.sources.join(', ') || NOT_AVAILABLE],
      ['Last published', publish?.lastPublished ?? (publish ? `${NOT_AVAILABLE}${publish.note ? ` (${publish.note})` : ''}` : 'Not read (no Dataverse metadata)')],
      ['Last modified', publish?.lastModified ?? (publish ? NOT_AVAILABLE : 'Not read (no Dataverse metadata)')],
      ['Modified after last publish', modified],
      ['Publish columns', publish ? [publish.publishedSource, publish.modifiedSource].filter(Boolean).join(' / ') || NOT_AVAILABLE : NOT_AVAILABLE],
      ['Preview or experimental flags', app.previewFlags.length ? app.previewFlags.join(', ') : 'None listed in Properties.json'],
      ['App type', app.layout.appType],
      ['Layout', app.layout.width && app.layout.height ? `${app.layout.width} x ${app.layout.height}` : undefined],
      ['Scale to fit', yesNo(app.layout.scaleToFit)],
      ['Lock orientation', yesNo(app.layout.lockOrientation)],
      ['Data row limit', app.layout.dataRowLimit],
      ['Package size', formatBytes(app.packageBytes)],
      ['Embedded media', `${app.media.count} file(s), ${formatBytes(app.media.totalBytes)}`],
    ]),
    heading('Theme and colors', 4),
    facts([
      ['Current theme (Themes.json)', app.theme.currentTheme],
      ['Custom themes', app.theme.customThemeCount],
      ['Classic controls', app.theme.classicControls],
      ['PCF-based controls (modern and code components)', app.theme.pcfControls],
      ['Hard-coded color properties', app.theme.hardCodedColors],
      ['Color properties that are not literals', app.theme.themedColors],
      ['Contrast pairs computed', app.theme.contrast.length],
      ['Contrast pairs that could not be computed', app.theme.contrastSkipped],
    ]),
    app.theme.palette.length
      ? table(['Color', 'Uses', 'Properties'], app.theme.palette.map((entry) => [entry.hex, entry.count, entry.properties.join(', ')]))
      : paragraph('No hard-coded colors were read.'),
    ...(app.theme.contrast.length
      ? [table(['Where', 'Foreground', 'Background', 'Ratio', 'Minimum', 'Result'], app.theme.contrast.map((pair) => [pair.location, pair.foreground, pair.background, `${pair.ratio}:1`, `${pair.minimum}:1`, pair.passes ? 'Pass' : 'Fail']))]
      : []),
    ...(Object.keys(app.theme.fontFamilies).length
      ? [paragraph(`Font families: ${Object.entries(app.theme.fontFamilies).map(([name, count]) => `${name} (${count})`).join(', ')}`)]
      : []),
    heading('Data sources and connections', 4),
    list(app.dataSources, 'No data sources were read.'),
    list(app.connections, 'No connections were read.'),
  ]
  if (app.goodPractices.length) blocks.push(heading('Good practices observed', 4), list(app.goodPractices))
  return blocks
}

export interface ReportOptions {
  /** Already masked by the caller (see {@link maskDisplayName}). */
  environmentLabel?: string
  ai?: { analysis: string; model?: string } | null
}

export function buildAnalysisReport(result: SolutionAnalysisResponse, options: ReportOptions = {}): AnalysisReport {
  const analysis = result.metadata
  const manifest = analysis.manifest
  const live = analysis.live?.solution
  const findings: Record<FindingSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 }
  for (const finding of analysis.findings) findings[finding.severity] += finding.occurrences
  const title = live?.displayName ?? manifest.displayName ?? result.metadata.solutionDisplayName ?? manifest.uniqueName ?? analysis.fileName

  const sections: ReportSection[] = []

  sections.push({
    title: 'Solution overview', kind: 'overview', blocks: [
      facts([
        ['Name', title],
        ['Unique name', live?.uniqueName ?? manifest.uniqueName],
        ['Version', live?.version ?? manifest.version],
        ['Publisher', live?.publisher ?? manifest.publisher],
        ['Publisher prefix', live?.publisherPrefix ?? manifest.publisherPrefix],
        ['Managed', yesNo(live?.isManaged ?? manifest.managed, 'Not reported')],
        ['Installed on (solution.installedon)', live ? live.installedOn : 'Not read (no Dataverse metadata)'],
        ['Last modified (solution.modifiedon)', live ? live.modifiedOn : 'Not read (no Dataverse metadata)'],
        ['Created on (solution.createdon)', live ? live.createdOn : 'Not read (no Dataverse metadata)'],
        ['Patch of another solution', live ? yesNo(live.isPatch) : 'Not read'],
        ['Patches / staged upgrade', live ? `${live.patchCount ?? NOT_AVAILABLE} patch(es); staged upgrade ${yesNo(live.hasStagedUpgrade)}` : 'Not read'],
        ['Environment (masked)', options.environmentLabel ?? 'Not provided'],
        ['Data source', sourceLabel(analysis)],
        ['Analyzer version', analysis.analyzer.version],
        ['Rule set version', analysis.analyzer.ruleSetVersion],
        ['Generated at', analysis.analyzer.generatedAt],
        ['Archive', analysis.source === 'dataverse-metadata' ? 'No package was analyzed' : analysis.fileName],
      ]),
      paragraph('This report is produced by deterministic rules. Heuristic findings are labeled with their confidence. AI recommendations, when present, are advisory.'),
    ],
  })

  sections.push({
    title: 'Health summary', kind: 'overview', blocks: [
      table(['Severity', 'Findings'], SEVERITIES.map((severity) => [severity, analysis.health.counts[severity]])),
      table(['Category', 'Score', 'Critical', 'High', 'Medium', 'Low'], analysis.health.categories.map((category) => [
        category.category, category.score === null ? 'Not scored (not analyzed)' : category.score,
        category.counts.critical, category.counts.high, category.counts.medium, category.counts.low,
      ])),
      paragraph(analysis.health.scoring.formula),
      table(['Severity', 'Weight'], SEVERITIES.map((severity) => [severity, analysis.health.scoring.severityWeights[severity]])),
      table(['Confidence', 'Factor'], (['high', 'medium', 'low'] as const).map((level) => [level, analysis.health.scoring.confidenceFactors[level]])),
    ],
  })

  sections.push({
    title: 'Coverage and limitations', kind: 'overview', blocks: [
      table(['Area', 'Status', 'Detail'], analysis.coverage.map((entry) => [entry.area, entry.status, entry.detail])),
      ...(analysis.warnings.length ? [heading('Warnings'), list(analysis.warnings)] : []),
      ...(analysis.statistics.findingsOmitted > 0 ? [paragraph(`${analysis.statistics.findingsOmitted} finding(s) were omitted to keep the report bounded.`)] : []),
    ],
  })

  sections.push({
    title: 'Recommendations', kind: 'evidence', blocks: analysis.recommendations.length
      ? [table(['#', 'Recommendation', 'Impact', 'Effort', 'Confidence', 'Affected', 'Why it matters', 'Documentation'], analysis.recommendations.map((entry, index) => [
        index + 1, entry.title, entry.impact, entry.effort, entry.confidence, entry.affected, entry.rationale, entry.docUrl,
      ]))]
      : [paragraph('No recommendations: the rules found nothing to report in the areas that were analyzed. See the coverage table for what was not analyzed.')],
  })

  sections.push({
    title: 'Findings', kind: 'evidence', blocks: analysis.findings.length
      ? analysis.findings.flatMap(findingBlocks)
      : [paragraph('No findings were reported. This is not a guarantee that the solution has no problems; see the coverage table.')],
  })

  sections.push({
    title: 'Canvas apps: engine version, publish and theme', kind: 'evidence', blocks: analysis.canvasApps.length
      ? analysis.canvasApps.flatMap(appBlocks)
      : [paragraph(analysis.source === 'dataverse-metadata' ? 'Canvas app packages were not analyzed in this run. See the coverage table.' : 'The package contains no canvas apps.')],
  })

  sections.push({
    title: 'Formula analysis', kind: 'evidence', blocks: analysis.canvasApps.length
      ? analysis.canvasApps.flatMap((app) => [
        heading(app.name),
        facts([
          ['Formulas', app.formulaStats.formulaCount],
          ['Characters of formula text', app.formulaStats.totalCharacters],
          ['Deepest bracket nesting', app.formulaStats.maxNestingDepth],
          ['Controls (excluding screens and App)', app.controlStats.total],
        ]),
        app.formulaStats.longest.length ? table(['Longest formulas', 'Characters'], app.formulaStats.longest.map((item) => [item.location, item.characters])) : paragraph('No formulas were read.'),
        app.formulaStats.mostComplex.length ? table(['Most complex formulas', 'Score', 'Depth'], app.formulaStats.mostComplex.map((item) => [item.location, item.score, item.depth])) : paragraph(''),
        Object.keys(app.formulaStats.functionUsage).length ? table(['Function', 'Calls'], Object.entries(app.formulaStats.functionUsage).slice(0, 25).map(([name, count]) => [name, count])) : paragraph('No function calls were read.'),
        app.screenStats.length ? table(['Screen', 'Controls', 'Formulas', 'Longest formula (characters)', 'Max nesting'], app.screenStats.map((screen) => [screen.screen, screen.controlCount, screen.formulaCount, screen.longest[0]?.characters ?? 0, screen.maxNestingDepth])) : paragraph('No screens were read.'),
      ])
      : [paragraph('No canvas app formulas were analyzed.')],
  })

  sections.push({
    title: 'Environment variables', kind: 'evidence', blocks: analysis.inventory.environmentVariables.length
      ? [table(['Schema name', 'Display name', 'Type', 'Default value', 'Current value', 'Current value set here', 'Differs', 'Referenced by'],
        analysis.inventory.environmentVariables.map((variable) => [
          variable.schemaName, variable.displayName, variable.type,
          variable.isSecret ? 'Secret: value not shown' : variable.defaultValue ?? (variable.hasDefaultValue ? 'Set (not read)' : 'None'),
          variable.isSecret ? 'Secret: value not shown' : variable.currentValue ?? (variable.hasCurrentValue === undefined ? 'Not read' : variable.hasCurrentValue ? 'Set (not shown)' : 'None'),
          variable.hasCurrentValue === undefined ? 'Not read' : yesNo(variable.hasCurrentValue),
          variable.isSecret ? 'Not compared' : variable.currentDiffersFromDefault === undefined ? 'Not compared' : yesNo(variable.currentDiffersFromDefault),
          variable.referencedBy === undefined ? undefined : variable.referencedBy.length ? variable.referencedBy.join('; ') : 'None found in the package',
        ]))]
      : [paragraph(analysis.live ? 'The solution has no environment variable definitions.' : 'No environment variable definitions were found in the package.')],
  })

  sections.push({
    title: 'Connection references and connectors', kind: 'evidence', blocks: analysis.connectionReferences.length
      ? [table(['Logical name', 'Connector', 'Kind', 'Connection bound here', 'Active', 'Used by'], analysis.connectionReferences.map((reference) => [
        reference.logicalName, reference.connector, reference.connectorKind,
        reference.hasConnection === undefined ? 'Not read' : yesNo(reference.hasConnection),
        reference.active === undefined ? 'Not read' : yesNo(reference.active),
        reference.usedBy.join('; ') || 'No flow in the package',
      ]))]
      : [paragraph('No connection references were found.')],
  })

  sections.push({
    title: 'Cloud flows', kind: 'evidence', blocks: analysis.flows.length
      ? [table(['Flow', 'State', 'Triggers', 'Connectors', 'Actions', 'Loops', 'Failure handlers', 'Findings'], analysis.flows.map((flow) => [
        flow.name, flow.state, flow.triggerTypes.join(', '), flow.connectors.join(', ') || 'None', flow.actionCount, flow.loopCount, flow.failureHandlers, flow.findingCount,
      ]))]
      : [paragraph(analysis.source === 'dataverse-metadata' ? 'Flow definitions need the package; see the publish table for flow state.' : 'No cloud flow definitions were found in the package.')],
  })

  if (analysis.live) {
    sections.push({
      title: 'Last published and last modified', kind: 'evidence', blocks: [
        paragraph('Published and modified are different facts. Canvas apps, model-driven apps and agents record both. Cloud flows and web resources record only a modified time (flows also have a state). "Modified after publish" is shown only when both times were read.'),
        analysis.live.timestamps.length
          ? table(['Type', 'Name', 'State', 'Last published', 'Last modified', 'Modified after publish', 'Columns'], analysis.live.timestamps.map((item) => [
            item.kind, item.name, item.state, item.publish.lastPublished, item.publish.lastModified,
            item.publish.modifiedAfterPublish === undefined ? 'Cannot be determined' : yesNo(item.publish.modifiedAfterPublish),
            [item.publish.publishedSource, item.publish.modifiedSource].filter(Boolean).join(' / '),
          ]))
          : paragraph('No components with timestamps were read.'),
      ],
    })
    sections.push({
      title: 'Components and dependencies', kind: 'evidence', blocks: [
        analysis.live.componentCounts.length
          ? table(['Component type', 'Count'], analysis.live.componentCounts.map((entry) => [entry.label, entry.count]))
          : paragraph('No components were read.'),
        heading('Missing dependencies'),
        analysis.live.dependencies.length
          ? table(['Required', 'Required type', 'Needed by'], analysis.live.dependencies.map((entry) => [entry.requiredComponent, entry.requiredType, entry.dependentComponent]))
          : paragraph(analysis.live.sections.find((section) => section.name === 'Missing dependencies')?.status === 'ok' ? 'No missing dependencies were reported.' : 'Missing dependencies could not be read.'),
      ],
    })
  }

  const inventory = analysis.inventory
  sections.push({
    title: 'Package inventory', kind: 'evidence', blocks: analysis.source === 'dataverse-metadata'
      ? [paragraph('No package was analyzed in this run.')]
      : [
        facts([['Forms', inventory.forms], ['Views', inventory.views]]),
        ...([
          ['Tables', inventory.entities], ['Cloud flows', inventory.flows], ['Classic workflows', inventory.classicWorkflows],
          ['Canvas apps', inventory.canvasApps], ['Model-driven apps', inventory.modelDrivenApps],
          ['Connection references', inventory.connectionReferences], ['Custom connectors', inventory.customConnectors],
          ['Web resources', inventory.webResources], ['Plug-in assemblies', inventory.pluginAssemblies], ['Security roles', inventory.securityRoles],
        ] as [string, string[]][]).flatMap(([label, values]) => [heading(`${label} (${values.length})`), list(values)]),
      ],
  })

  const stats = analysis.statistics
  sections.push({
    title: 'Analysis statistics', kind: 'evidence', blocks: [
      facts([
        ['Archive size', analysis.source === 'dataverse-metadata' ? NOT_AVAILABLE : formatBytes(stats.archiveBytes)],
        ['Files', stats.totalFiles], ['Canvas apps analyzed', stats.canvasAppsAnalyzed], ['Formulas analyzed', stats.formulasAnalyzed],
        ['Flows read', stats.flowsLinted], ['Findings reported', stats.totalFindings], ['Findings omitted by the cap', stats.findingsOmitted],
        ['Critical findings', stats.criticalFindings], ['High findings', stats.highFindings],
      ]),
      ...(Object.keys(stats.filesByType).length ? [table(['File type', 'Count'], Object.entries(stats.filesByType).map(([type, count]) => [type, count]))] : []),
    ],
  })

  if (options.ai?.analysis.trim()) {
    let current: ReportSection = { title: 'AI summary', kind: 'ai', blocks: [paragraph(`Generated by ${options.ai.model ?? 'the configured model'} from the disclosed summary. Advisory only.`)] }
    sections.push(current)
    for (const block of parseReportBlocks(options.ai.analysis)) {
      if (block.type === 'heading' && block.level <= 2) {
        current = { title: reportPlainText(block.text), kind: 'ai', blocks: [], sourceHeadingLevel: block.level }
        sections.push(current)
      } else current.blocks.push(block)
    }
  }

  return {
    title,
    findings,
    sections,
    fileName: `${(live?.uniqueName ?? manifest.uniqueName ?? result.metadata.solutionName ?? 'solution').replace(/[^a-z0-9_-]/gi, '-').slice(0, 100)}-analysis.pdf`,
  }
}

// ---- Exports -------------------------------------------------------------

const MARKDOWN_SPECIAL = /[\\`*_{}[\]<>#+!|~]/g

/** Escapes text so solution content cannot become Markdown structure or inline HTML. */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/\r?\n/g, ' ')
    .replace(MARKDOWN_SPECIAL, (character) => `\\${character}`)
    // A leading "1." or "-" would start a list. Version numbers such as 2.0.0 stay readable.
    .replace(/^(\d+)\.(?=\s|$)/, '$1\\.')
    .replace(/^-/, '\\-')
}

function markdownBlocks(blocks: ReportBlock[], formatted: boolean, depth = 0): string[] {
  const text = (value: string) => (formatted ? reportPlainText(value, true) : value)
  const out: string[] = []
  for (const block of blocks) {
    if (block.type === 'heading') out.push(`${'#'.repeat(Math.min(6, 3 + Math.max(0, depth)))} ${escapeMarkdown(text(block.text))}`, '')
    else if (block.type === 'paragraph') out.push(escapeMarkdown(text(block.text)), '')
    else if (block.type === 'quote') out.push(`> ${escapeMarkdown(text(block.text))}`, '')
    else if (block.type === 'code') out.push('```text', block.text.replace(/```/g, "'''"), '```', '')
    else if (block.type === 'list') {
      block.items.forEach((item, index) => {
        const inner = markdownBlocks(item, formatted, depth).filter((line) => line !== '').join(' ')
        out.push(`${block.ordered ? `${block.start + index}.` : '-'} ${inner}`)
      })
      out.push('')
    } else if (block.type === 'table') {
      const columns = Math.max(block.headers.length, ...block.rows.map((row) => row.length), 1)
      const cell = (value: string | undefined) => escapeMarkdown(text(value ?? ''))
      out.push(`| ${Array.from({ length: columns }, (_, i) => cell(block.headers[i] ?? `Column ${i + 1}`)).join(' | ')} |`)
      out.push(`| ${Array.from({ length: columns }, () => '---').join(' | ')} |`)
      for (const row of block.rows) out.push(`| ${Array.from({ length: columns }, (_, i) => cell(row[i])).join(' | ')} |`)
      out.push('')
    }
  }
  return out
}

export function reportToMarkdown(report: AnalysisReport): string {
  const lines = [`# ${escapeMarkdown(report.title)} - solution analysis`, '']
  for (const section of report.sections) {
    lines.push(`## ${escapeMarkdown(section.title)}`, '', ...markdownBlocks(section.blocks, section.kind === 'ai'))
  }
  return `${lines.join('\n').trimEnd()}\n`
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character])
}

const DOC_PREFIX = 'https://learn.microsoft.com/'

function htmlText(value: string, formatted: boolean): string {
  const plain = formatted ? reportPlainText(value, true) : value
  // Only Microsoft Learn links become anchors; everything else stays inert text.
  if (plain.startsWith(DOC_PREFIX) && !/[\s"'<>]/.test(plain)) {
    return `<a href="${escapeHtml(plain)}" rel="noopener noreferrer">${escapeHtml(plain)}</a>`
  }
  return escapeHtml(plain)
}

function htmlBlocks(blocks: ReportBlock[], formatted: boolean): string {
  return blocks.map((block) => {
    if (block.type === 'table') {
      const columns = Math.max(block.headers.length, ...block.rows.map((row) => row.length), 1)
      const head = Array.from({ length: columns }, (_, i) => `<th scope="col">${htmlText(block.headers[i] ?? `Column ${i + 1}`, formatted)}</th>`).join('')
      const body = block.rows.map((row) => `<tr>${Array.from({ length: columns }, (_, i) => `<td>${htmlText(row[i] ?? '', formatted)}</td>`).join('')}</tr>`).join('')
      return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
    }
    if (block.type === 'heading') return `<h3>${htmlText(block.text, formatted)}</h3>`
    if (block.type === 'list') {
      const tag = block.ordered ? 'ol' : 'ul'
      return `<${tag}>${block.items.map((item) => `<li>${htmlBlocks(item, formatted)}</li>`).join('')}</${tag}>`
    }
    if (block.type === 'code') return `<pre>${escapeHtml(block.text)}</pre>`
    if (block.type === 'quote') return `<blockquote>${htmlText(block.text, formatted)}</blockquote>`
    return block.text ? `<p>${htmlText(block.text, formatted)}</p>` : ''
  }).join('\n')
}

/** A self-contained HTML document: no scripts, no external resources, every value escaped. */
export function reportToHtml(report: AnalysisReport): string {
  const sections = report.sections.map((section, index) =>
    `<section aria-labelledby="s${index}"><h2 id="s${index}">${escapeHtml(section.title)}</h2>${htmlBlocks(section.blocks, section.kind === 'ai')}</section>`).join('\n')
  return `<!doctype html>
<html lang="en-US"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(report.title)} - solution analysis</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:72rem;padding:0 1rem;color:#1b1b1b}table{border-collapse:collapse;width:100%;margin:.75rem 0;overflow-wrap:anywhere}th,td{border:1px solid #767676;padding:.35rem .5rem;text-align:left;vertical-align:top}th{background:#f0f0f0}pre{white-space:pre-wrap;background:#f6f6f6;padding:.5rem}a{color:#0b5cad}</style>
</head><body><h1>${escapeHtml(report.title)} - solution analysis</h1>
${sections}
</body></html>
`
}

/** The complete analysis as JSON. It holds no secret values by construction. */
export function reportToJson(result: SolutionAnalysisResponse): string {
  return `${JSON.stringify(result.metadata, null, 2)}\n`
}
