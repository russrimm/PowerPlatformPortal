import type { FindingSeverity, SolutionAnalysisResponse } from './types'

export type ReportBlock =
  | { type: 'heading'; text: string; level: number }
  | { type: 'paragraph' | 'code' | 'quote'; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: ReportBlock[][] }
  | { type: 'table'; headers: string[]; rows: string[][] }

export interface ReportSection {
  title: string
  kind: 'ai' | 'evidence' | 'overview'
  blocks: ReportBlock[]
  sourceHeadingLevel?: number
}

export interface AnalysisReport {
  title: string
  fileName: string
  findings: Record<FindingSeverity, number>
  sections: ReportSection[]
}

export interface InlinePart {
  type: 'text' | 'strong' | 'em' | 'code' | 'link'
  text: string
  href?: string
}

// Model output never becomes HTML. Unsupported markup remains readable text.
export function reportInline(text: string): InlinePart[] {
  const pattern = /(`+)([\s\S]*?)\1|!?\[([^\]]*)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|(?<![\p{L}\p{N}_])__([^_]+)__(?![\p{L}\p{N}_])|\*([^*]+)\*|(?<![\p{L}\p{N}_])_([^_]+)_(?![\p{L}\p{N}_])/gu
  const parts: InlinePart[] = []
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > cursor) parts.push({ type: 'text', text: text.slice(cursor, index) })
    if (match[1]) parts.push({ type: 'code', text: match[2] })
    else if (match[3] !== undefined) {
      const href = /^https?:\/\/[^<>"\s]+$/i.test(match[4]) ? match[4] : undefined
      parts.push(href
        ? { type: 'link', text: match[3] || href, href }
        : { type: 'text', text: `${match[3]} (${match[4]})` })
    } else if (match[5] || match[6]) {
      parts.push({ type: 'strong', text: match[5] ?? match[6] })
    } else parts.push({ type: 'em', text: match[7] ?? match[8] })
    cursor = index + match[0].length
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) })
  return parts
}

export function reportPlainText(text: string, includeUrls = false): string {
  return reportInline(text).map(part => {
    if (part.type === 'code' || part.type === 'text') return part.text
    const label = reportPlainText(part.text)
    return part.href && includeUrls && label !== part.href ? `${label} (${part.href})` : label
  }).join('')
}

function tableCells(line: string): string[] {
  // Escaped pipes and pipes within code are cell content, not delimiters.
  const cells: string[] = []
  let cell = ''
  let code = false
  const value = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '\\' && value[i + 1] === '|') { cell += '|'; i += 1 }
    else if (value[i] === '`') { code = !code; cell += value[i] }
    else if (value[i] === '|' && !code) { cells.push(cell.trim()); cell = '' }
    else cell += value[i]
  }
  cells.push(cell.trim())
  return cells
}

const bullet = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/
const tableSeparator = (line: string) =>
  line.includes('|') && tableCells(line).every(cell => /^:?-{3,}:?$/.test(cell))

export function parseReportBlocks(markdown: string): ReportBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ReportBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim() || /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { i += 1; continue }
    const fence = line.match(/^\s*(`{3,}|~{3,})/)
    if (fence) {
      const content: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) content.push(lines[i++])
      blocks.push({ type: 'code', text: content.join('\n') })
      if (i < lines.length) i += 1
      continue
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?$/)
    if (heading) {
      blocks.push({ type: 'heading', text: heading[2], level: heading[1].length })
      i += 1
      continue
    }
    if (i + 1 < lines.length && tableSeparator(lines[i + 1])) {
      const headers = tableCells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(tableCells(lines[i++]))
      blocks.push({ type: 'table', headers, rows })
      continue
    }
    const first = line.match(bullet)
    if (first) {
      const ordered = /^\d/.test(first[2])
      const indent = first[1].length
      const items: ReportBlock[][] = []
      while (i < lines.length) {
        const item = lines[i].match(bullet)
        if (!item || item[1].length !== indent || /^\d/.test(item[2]) !== ordered) break
        const content = [item[3]]
        const contentIndent = item[1].length + item[2].length + 1
        i += 1
        while (i < lines.length) {
          if (!lines[i].trim()) {
            if (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) { content.push(''); i += 1; continue }
            break
          }
          const leading = lines[i].match(/^\s*/)?.[0].length ?? 0
          if (leading <= indent) break
          content.push(lines[i++].slice(Math.min(leading, contentIndent)))
        }
        items.push(parseReportBlocks(content.join('\n')))
        while (i < lines.length && !lines[i].trim()) i += 1
      }
      blocks.push({ type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items })
      continue
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''))
      blocks.push({ type: 'quote', text: quote.join('\n') })
      continue
    }
    // Keep unfamiliar syntax and every nonblank prose line rather than dropping evidence.
    blocks.push({ type: 'paragraph', text: line })
    i += 1
  }
  return blocks
}

const paragraph = (text: string): ReportBlock => ({ type: 'paragraph', text })
const heading = (text: string): ReportBlock => ({ type: 'heading', text, level: 3 })
const list = (values: string[], empty = 'None reported.'): ReportBlock =>
  values.length
    ? { type: 'list', ordered: false, start: 1, items: values.map(value => [paragraph(value)]) }
    : paragraph(empty)
const facts = (entries: [string, unknown][]): ReportBlock => ({
  type: 'table',
  headers: ['Detail', 'Value'],
  rows: entries.filter(([, value]) => value !== undefined).map(([label, value]) => [label, String(value)]),
})

export function buildAnalysisReport(result: SolutionAnalysisResponse): AnalysisReport {
  const m = result.metadata
  const manifest = m.manifest
  const findings: Record<FindingSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 }
  for (const finding of [...m.security, ...m.flowLint.flatMap(flow => flow.findings), ...m.canvasApps.flatMap(app => app.findings)]) {
    findings[finding.severity] += 1
  }
  const title = manifest.displayName ?? m.solutionDisplayName ?? manifest.uniqueName ?? m.fileName
  const sections: ReportSection[] = [{
    title: 'Solution overview', kind: 'overview', blocks: [
      facts([
        ['Name', title], ['Unique name', manifest.uniqueName ?? m.solutionName],
        ['Version', manifest.version ?? m.version], ['Publisher', manifest.publisher ?? m.publisher],
        ['Publisher prefix', manifest.publisherPrefix],
        ['Managed', manifest.managed === undefined ? 'Not reported' : manifest.managed ? 'Yes' : 'No'],
        ['Source', m.source === 'upload' ? 'Uploaded ZIP' : 'Dataverse export'], ['Archive', m.fileName],
        ['AI model', m.model], ['AI tokens used', m.tokensUsed], ['Approximate brief tokens', m.briefTokens],
      ]),
      paragraph('AI recommendations are advisory. Review the evidence and analysis limitations before making changes.'),
    ],
  }]
  if (m.warnings.length || result.analysisError || !result.analysis?.trim()) {
    sections.push({ title: 'Analysis limitations', kind: 'overview', blocks: [
      ...m.warnings.map(paragraph),
      ...(!result.analysis?.trim() ? [paragraph('The AI summary is unavailable. The returned deterministic findings are included below.')] : []),
      ...(result.analysisError ? [paragraph(result.analysisError)] : []),
    ] })
  }
  if (result.analysis?.trim()) {
    let current: ReportSection = { title: 'AI review', kind: 'ai', blocks: [] }
    for (const block of parseReportBlocks(result.analysis)) {
      if (block.type === 'heading' && block.level <= 2) {
        if (current.blocks.length && !sections.includes(current)) sections.push(current)
        current = { title: reportPlainText(block.text), kind: 'ai', blocks: [], sourceHeadingLevel: block.level }
        // Retain even a title-only section, including the model's report title.
        sections.push(current)
      } else current.blocks.push(block)
    }
    if (!sections.includes(current) && current.blocks.length) sections.push(current)
  }
  // A section is built once and consumed by both the screen and PDF, without display caps.
  const inventoryBlocks: ReportBlock[] = [facts([
    ['Forms', m.inventory.forms], ['Views', m.inventory.views],
  ])]
  const inventories: [string, string[]][] = [
    ['Tables', m.inventory.entities], ['Cloud flows', m.inventory.flows],
    ['Classic workflows', m.inventory.classicWorkflows], ['Canvas apps', m.inventory.canvasApps],
    ['Model-driven apps', m.inventory.modelDrivenApps], ['Connection references', m.inventory.connectionReferences],
    ['Custom connectors', m.inventory.customConnectors], ['Web resources', m.inventory.webResources],
    ['Plugin assemblies', m.inventory.pluginAssemblies], ['Security roles', m.inventory.securityRoles],
  ]
  for (const [label, values] of inventories) inventoryBlocks.push(heading(`${label} (${values.length})`), list(values))
  inventoryBlocks.push(heading(`Environment variables (${m.inventory.environmentVariables.length})`))
  for (const variable of m.inventory.environmentVariables) {
    inventoryBlocks.push(facts([
      ['Schema name', variable.schemaName], ['Display name', variable.displayName],
      ['Description', variable.description], ['Secret-backed', variable.isSecret ? 'Yes' : 'No'],
      ['Required', variable.isRequired ? 'Yes' : 'No'], ['Has default value', variable.hasDefaultValue ? 'Yes' : 'No'],
    ]))
  }
  if (!m.inventory.environmentVariables.length) inventoryBlocks.push(paragraph('None reported.'))
  sections.push({ title: 'Component inventory', kind: 'evidence', blocks: inventoryBlocks })
  sections.push({ title: 'Security findings', kind: 'evidence', blocks: m.security.length ? m.security.flatMap(finding => [
    heading(`${finding.severity.toUpperCase()}: ${finding.subject}`),
    paragraph(finding.detail), facts([['Category', finding.category], ['File', finding.file]]),
    ...(finding.preview ? [{ type: 'code' as const, text: finding.preview }] : []),
  ]) : [paragraph('No security findings were returned. This is not a guarantee that the solution is secure.')] })
  sections.push({ title: 'Cloud flow findings', kind: 'evidence', blocks: m.flowLint.length ? m.flowLint.flatMap(flow => [
    heading(flow.flowName), paragraph(`File: ${flow.fileName}`),
    paragraph(`Findings: ${flow.summary.total} (${flow.summary.critical} critical, ${flow.summary.high} high, ${flow.summary.medium} medium, ${flow.summary.low} low)`),
    ...flow.findings.flatMap(finding => [
      heading(`${finding.severity.toUpperCase()}: ${finding.rule}`), paragraph(finding.message),
      ...(finding.path ? [paragraph(`Location: ${finding.path}`)] : []),
    ]),
  ]) : [paragraph('No cloud flow lint results were returned.')] })
  sections.push({ title: 'Canvas app findings', kind: 'evidence', blocks: m.canvasApps.length ? m.canvasApps.flatMap(app => [
    heading(app.name), facts([['Path', app.path], ['Version', app.version], ['Formulas analyzed', app.formulasAnalyzed]]),
    ...(app.error ? [paragraph(`Analysis error: ${app.error}`)] : []),
    heading('Screens'), list(app.screens), heading('Data sources'), list(app.dataSources),
    heading('Connections'), list(app.connections),
    ...app.findings.flatMap(finding => [
      heading(`${finding.severity.toUpperCase()}: ${finding.context}`), paragraph(finding.message),
      ...(finding.sample ? [{ type: 'code' as const, text: finding.sample }] : []),
    ]),
    ...(!app.findings.length && !app.error ? [paragraph('No formula findings were returned.')] : []),
    heading('Good practices'), list(app.goodPractices),
  ]) : [paragraph('No Canvas App analysis results were returned.')] })
  const s = m.statistics
  sections.push({ title: 'Analysis statistics', kind: 'evidence', blocks: [facts([
    ['Archive size (bytes)', s.archiveBytes], ['Files', s.totalFiles], ['Directories', s.totalDirectories],
    ['Duplicate files skipped', s.duplicateFilesSkipped], ['Canvas apps analyzed', s.canvasAppsAnalyzed],
    ['Formulas analyzed', s.formulasAnalyzed], ['Flows linted', s.flowsLinted],
    ['Flow findings', s.flowFindings], ['Security findings', s.securityFindings],
    ['Critical findings', s.criticalFindings], ['High findings', s.highFindings],
  ]), { type: 'table', headers: ['File type', 'Count'], rows: Object.entries(s.filesByType).map(([type, count]) => [type, String(count)]) }] })
  return {
    title, findings, sections,
    fileName: `${(manifest.uniqueName ?? m.solutionName ?? 'solution').replace(/[^a-z0-9_-]/gi, '-').slice(0, 100)}-analysis.pdf`,
  }
}
