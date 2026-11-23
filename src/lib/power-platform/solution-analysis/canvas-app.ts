import 'server-only'
import AdmZip from 'adm-zip'
import type { CanvasAppSummary, CanvasFormulaFinding, FindingSeverity } from './types'

/**
 * Canvas App (`.msapp`) analyzer.
 *
 * A `.msapp` is itself a ZIP, so a solution export nests one archive per Canvas
 * App. Treating that file as an opaque blob — as the previous inline analyzer
 * did — meant no Power Fx was ever inspected. This descends into the archive and
 * lints the formulas.
 *
 * Two source layouts exist and both are handled:
 *   - classic: `Src/<Screen>.json` with a `TopParent` control tree
 *   - modern:  `Src/<Screen>.fx.yaml` with Power Fx YAML
 *
 * Derived from `scripts/extract-msapp-summary.cjs`, with severities attached and
 * the modern YAML layout added.
 */

/** Control properties whose values are Power Fx formulas. */
const FORMULA_PROPERTIES = new Set([
  'OnSelect',
  'OnVisible',
  'OnHidden',
  'OnStart',
  'OnChange',
  'OnCheck',
  'OnUncheck',
  'OnSuccess',
  'OnFailure',
  'OnReset',
  'OnTimerEnd',
  'OnTimerStart',
  'Items',
  'Default',
  'DefaultSelectedItems',
  'Text',
  'DisplayMode',
  'Visible',
  'Fill',
  'Update',
])

/** How deep to walk nested objects that are not `Children` arrays. */
const MAX_CONTROL_DEPTH = 6

/** Cap on retained findings per app, to keep the brief bounded. */
const MAX_FINDINGS_PER_APP = 40

interface FormulaRule {
  severity: FindingSeverity
  message: string
  test: (formula: string, context: string) => boolean
}

/**
 * Functions that force a `Filter()`/`LookUp()` predicate to evaluate
 * client-side. Delegation then silently falls back to the row limit, so the app
 * returns wrong results rather than an error — the most common and most costly
 * canvas app defect.
 */
const NON_DELEGABLE_IN_PREDICATE =
  /\b(?:Left|Right|Mid|Len|Find|Concatenate|Upper|Lower|Trim|Substitute|Replace|Value|Text|DateAdd|DateDiff|Distinct|GroupBy|CountRows|Sum|Average)\s*\(/

const FORMULA_RULES: FormulaRule[] = [
  {
    severity: 'critical',
    message: 'Possible SQL injection: string concatenation inside a SQL statement',
    test: (formula) =>
      (formula.includes('Concat(') || formula.includes('&')) &&
      /\b(SELECT|INSERT|UPDATE|DELETE|DROP)\b/i.test(formula),
  },
  {
    severity: 'critical',
    message: 'Possible hardcoded credential or API key in a formula',
    test: (formula) =>
      /\b(secret|password|apikey|api_key|token|credential)\b/i.test(formula) &&
      /["'][^"']{8,}["']/.test(formula) &&
      !/\bParam\(|\bEnvironment\.|varSecure/i.test(formula),
  },
  {
    severity: 'high',
    message: 'Insecure HTTP endpoint referenced; use HTTPS',
    test: (formula) => /http:\/\/(?!localhost|127\.0\.0\.1)/i.test(formula),
  },
  {
    severity: 'high',
    message: 'Credential value passed through Text(), which can expose it in the UI',
    test: (formula) => formula.includes('Text(') && /password|secret|apikey|token/i.test(formula),
  },
  {
    severity: 'medium',
    message: 'Patch() inside ForAll() issues one call per row; collect and patch a table instead',
    test: (formula) => formula.includes('ForAll(') && formula.includes('Patch('),
  },
  {
    severity: 'medium',
    message: 'LookUp() inside ForAll() creates an N+1 query pattern',
    test: (formula) => formula.includes('ForAll(') && formula.includes('LookUp('),
  },
  {
    severity: 'medium',
    message: 'Complex multi-condition Filter() may not delegate and will cap at the row limit',
    test: (formula) => formula.includes('Filter(') && (formula.match(/&&/g) ?? []).length >= 3,
  },
  {
    severity: 'medium',
    message: 'Non-delegable function used against a data source; results may be truncated',
    test: (formula) => /\b(Search|Sort|SortByColumns)\s*\(/.test(formula) && formula.includes('Filter('),
  },
  {
    severity: 'high',
    message:
      'Non-delegable function inside a Filter()/LookUp() predicate. The query runs client-side against only the first 500-2000 rows, so results are silently wrong on large tables',
    test: (formula) =>
      /\b(?:Filter|LookUp)\s*\(/.test(formula) && NON_DELEGABLE_IN_PREDICATE.test(formula),
  },
  {
    severity: 'low',
    message: 'ClearCollect() on a screen event reloads data on every visit',
    test: (formula, context) => formula.includes('ClearCollect(') && context.includes('OnVisible'),
  },
]

const GOOD_PRACTICE_RULES: { message: string; test: (formula: string) => boolean }[] = [
  { message: 'Uses Concurrent() to parallelize independent calls', test: (f) => f.includes('Concurrent(') },
  { message: 'Uses With() to scope intermediate values', test: (f) => f.includes('With(') },
  { message: 'Uses IfError()/Trace() for error handling', test: (f) => f.includes('IfError(') || f.includes('Trace(') },
]

function analyzeFormula(
  formula: string,
  context: string,
): { findings: CanvasFormulaFinding[]; goodPractices: string[] } {
  const findings: CanvasFormulaFinding[] = []
  const goodPractices: string[] = []

  if (!formula || formula.length < 3) return { findings, goodPractices }

  for (const rule of FORMULA_RULES) {
    if (!rule.test(formula, context)) continue
    findings.push({
      context,
      severity: rule.severity,
      message: rule.message,
      sample: formula.length > 240 ? `${formula.slice(0, 240)}…` : formula,
    })
  }

  for (const rule of GOOD_PRACTICE_RULES) {
    if (rule.test(formula)) goodPractices.push(rule.message)
  }

  return { findings, goodPractices }
}

/** Builds a readable context label, dropping empty and repeated segments. */
function joinContext(...parts: (string | undefined)[]): string {
  const segments: string[] = []
  for (const part of parts) {
    for (const raw of (part ?? '').split('.')) {
      const value = raw.trim()
      if (!value) continue
      if (segments[segments.length - 1] === value) continue
      segments.push(value)
    }
  }
  return segments.join('.')
}

/** Walks a classic control tree, collecting formula-bearing properties. */
function walkControlTree(
  node: unknown,
  screenName: string,
  controlPath: string,
  depth: number,
  visit: (formula: string, context: string) => void,
): void {
  if (!node || typeof node !== 'object' || depth > MAX_CONTROL_DEPTH) return

  const record = node as Record<string, unknown>
  const controlName = typeof record.Name === 'string' ? record.Name : ''
  const scope = joinContext(controlPath, controlName)

  for (const [key, value] of Object.entries(record)) {
    if (key === 'Children' && Array.isArray(value)) {
      for (const child of value) {
        walkControlTree(child, screenName, scope, depth + 1, visit)
      }
      continue
    }

    if (typeof value === 'string') {
      if (FORMULA_PROPERTIES.has(key)) {
        visit(value, joinContext(screenName, scope, key))
      }
      continue
    }

    // `Rules` arrays carry { Property, InvariantScript } pairs in some versions.
    if (key === 'Rules' && Array.isArray(value)) {
      for (const rule of value) {
        if (!rule || typeof rule !== 'object') continue
        const entry = rule as Record<string, unknown>
        const property = typeof entry.Property === 'string' ? entry.Property : 'Rule'
        const script =
          typeof entry.InvariantScript === 'string'
            ? entry.InvariantScript
            : typeof entry.Script === 'string'
              ? entry.Script
              : null
        if (script) visit(script, joinContext(screenName, scope, property))
      }
      continue
    }

    if (value && typeof value === 'object') {
      walkControlTree(value, screenName, scope, depth + 1, visit)
    }
  }
}

/**
 * Scans a modern `.fx.yaml` screen source.
 *
 * Power Fx YAML is not standard YAML — formula values start with `=` and block
 * scalars carry expression syntax that trips general parsers. A line scanner is
 * more tolerant and is sufficient to recover `Property: =formula` pairs and
 * their enclosing control names.
 */
function scanPowerFxYaml(
  source: string,
  screenName: string,
  visit: (formula: string, context: string) => void,
): void {
  const lines = source.split(/\r?\n/)
  // Indent width → control name, so a property can name its nearest control.
  const controlByIndent = new Map<number, string>()
  let pending: { context: string; indent: number; parts: string[] } | null = null

  const flush = () => {
    if (!pending) return
    const formula = pending.parts.join('\n').trim()
    if (formula) visit(formula, pending.context)
    pending = null
  }

  for (const line of lines) {
    if (!line.trim()) {
      if (pending) pending.parts.push('')
      continue
    }

    const indent = line.length - line.trimStart().length

    if (pending) {
      // Block scalar continues while indented deeper than its key.
      if (indent > pending.indent) {
        pending.parts.push(line.trim())
        continue
      }
      flush()
    }

    const trimmed = line.trim()

    const controlMatch = trimmed.match(/^-?\s*([A-Za-z_][\w]*)\s+As\s+[\w.]+/)
    if (controlMatch) {
      controlByIndent.set(indent, controlMatch[1])
      for (const key of [...controlByIndent.keys()]) {
        if (key > indent) controlByIndent.delete(key)
      }
      continue
    }

    const propertyMatch = trimmed.match(/^([A-Za-z_][\w]*)\s*:\s*(.*)$/)
    if (!propertyMatch) continue

    const [, property, rawValue] = propertyMatch
    if (!FORMULA_PROPERTIES.has(property)) continue

    let control = ''
    for (const [key, name] of controlByIndent) {
      if (key < indent) control = name
    }
    const context = joinContext(screenName, control, property)

    const value = rawValue.trim()
    if (value === '|' || value === '|-' || value === '=|' || value === '|+') {
      pending = { context, indent, parts: [] }
      continue
    }

    const formula = value.startsWith('=') ? value.slice(1).trim() : value
    if (formula) visit(formula, context)
  }

  flush()
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function severityRank(severity: FindingSeverity): number {
  return { critical: 0, high: 1, medium: 2, low: 3 }[severity]
}

/**
 * Analyzes one Canvas App archive.
 *
 * @param path `.msapp` path inside the solution, used for reporting.
 * @param buffer Raw `.msapp` bytes.
 */
export function analyzeCanvasApp(path: string, buffer: Buffer): CanvasAppSummary {
  const name = (path.split('/').pop() ?? path).replace(/\.msapp$/i, '')
  const summary: CanvasAppSummary = {
    path,
    name,
    screens: [],
    dataSources: [],
    connections: [],
    formulasAnalyzed: 0,
    findings: [],
    goodPractices: [],
  }

  let zip: AdmZip
  try {
    zip = new AdmZip(buffer)
  } catch (error) {
    summary.error = error instanceof Error ? error.message : 'Unreadable Canvas App archive'
    return summary
  }

  const goodPractices = new Set<string>()
  const visit = (formula: string, context: string) => {
    summary.formulasAnalyzed += 1
    const result = analyzeFormula(formula, context)
    summary.findings.push(...result.findings)
    for (const practice of result.goodPractices) goodPractices.add(practice)
  }

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue

    const entryPath = entry.entryName
    const lower = entryPath.toLowerCase()

    try {
      if (lower === 'properties.json') {
        const properties = safeJsonParse(zip.readAsText(entry)) as Record<string, unknown> | null
        if (properties) {
          if (typeof properties.Name === 'string') summary.name = properties.Name
          if (typeof properties.DocVersion === 'string') summary.version = properties.DocVersion
          else if (typeof properties.AuthoringTool === 'string') summary.version = properties.AuthoringTool
        }
        continue
      }

      if (lower === 'connections.json') {
        const connections = safeJsonParse(zip.readAsText(entry))
        if (connections && typeof connections === 'object') {
          for (const value of Object.values(connections as Record<string, unknown>)) {
            const record = value as Record<string, unknown> | null
            const display =
              record && typeof record.displayName === 'string'
                ? record.displayName
                : record && typeof record.connectionRef === 'object' && record.connectionRef
                  ? String((record.connectionRef as Record<string, unknown>).displayName ?? '')
                  : ''
            if (display) summary.connections.push(display)
          }
          if (summary.connections.length === 0) {
            summary.connections.push(...Object.keys(connections as Record<string, unknown>))
          }
        }
        continue
      }

      if (lower.startsWith('references/datasources.json') || lower === 'datasources.json') {
        const parsed = safeJsonParse(zip.readAsText(entry)) as Record<string, unknown> | null
        const list = Array.isArray(parsed?.DataSources) ? parsed.DataSources : []
        for (const item of list) {
          const record = item as Record<string, unknown> | null
          if (record && typeof record.Name === 'string') summary.dataSources.push(record.Name)
        }
        continue
      }

      if (lower.startsWith('src/') && lower.endsWith('.fx.yaml')) {
        const screenName = (entryPath.split('/').pop() ?? entryPath).replace(/\.fx\.yaml$/i, '')
        summary.screens.push(screenName)
        scanPowerFxYaml(zip.readAsText(entry), screenName, visit)
        continue
      }

      if (lower.startsWith('src/') && lower.endsWith('.json')) {
        const screenName = (entryPath.split('/').pop() ?? entryPath).replace(/\.json$/i, '')
        const parsed = safeJsonParse(zip.readAsText(entry)) as Record<string, unknown> | null
        if (!parsed) continue
        if (parsed.TopParent) {
          summary.screens.push(screenName)
          walkControlTree(parsed.TopParent, screenName, '', 0, visit)
        } else if (parsed.ControlPropertyState || parsed.Children) {
          walkControlTree(parsed, screenName, '', 0, visit)
        }
      }
    } catch {
      // A single unreadable entry should not abort the whole app.
    }
  }

  summary.screens = [...new Set(summary.screens)].sort()
  summary.dataSources = [...new Set(summary.dataSources)].sort()
  summary.connections = [...new Set(summary.connections)].sort()
  summary.goodPractices = [...goodPractices]

  // Deduplicate identical message+context pairs, then keep the worst findings.
  const seen = new Set<string>()
  summary.findings = summary.findings
    .filter((finding) => {
      const key = `${finding.severity}|${finding.context}|${finding.message}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .slice(0, MAX_FINDINGS_PER_APP)

  return summary
}

/** Analyzes every Canvas App archive found in a solution. */
export function analyzeCanvasApps(archives: Record<string, Buffer>): CanvasAppSummary[] {
  return Object.entries(archives).map(([path, buffer]) => analyzeCanvasApp(path, buffer))
}
