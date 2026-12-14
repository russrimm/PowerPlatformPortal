import {
  contrastRatio,
  minimumContrast,
  parseColorFormula,
  toHex,
  type Rgba,
} from './colors'
import {
  callArguments,
  descendantCalls,
  scanFormula,
  type FormulaFacts,
} from './formula'
import {
  parseCanvasApp,
  readEngineInfo,
  readLayoutInfo,
  readPreviewFlags,
  type ParsedCanvasApp,
  type ParsedControl,
} from './canvas-parse'
import { classifyEnvironmentLiteral, isSecretLiteral, LITERAL_LABELS, type LiteralKind } from './redact'
import { makeFinding } from './rules'
import type {
  AnalysisFinding,
  CanvasAppSummary,
  ContrastPair,
  FindingLocation,
  FormulaStats,
  PaletteEntry,
  ScreenStats,
  ThemeAnalysis,
} from './types'

/**
 * Deterministic rule evaluation for one Canvas App.
 *
 * Every number here comes from properties the parser read. Thresholds are
 * constants below so tests and the rule catalog can refer to them.
 */

export const THRESHOLDS = {
  longFormulaChars: 1_500,
  nestedIfDepth: 4,
  setCallsPerApp: 40,
  controlsPerScreen: 300,
  dataSourcesPerApp: 15,
  mediaFileBytes: 1024 * 1024,
  mediaTotalBytes: 10 * 1024 * 1024,
  defaultDataRowLimit: 500,
  repeatedCalls: 3,
  fontFamilies: 3,
  fontSizes: 8,
  hardCodedColorsMinimum: 10,
  hardCodedColorShare: 0.8,
  classicMinimumControls: 10,
} as const

const NON_DELEGABLE = new Set(['Len', 'Trim', 'TrimEnds', 'Text'])
const QUERY_FUNCTIONS = new Set(['Filter', 'LookUp', 'Sort', 'SortByColumns', 'Search'])
const GALLERY_CALLS = new Set(['LookUp', 'Filter', 'CountRows', 'Sum', 'CountIf'])
const REPEAT_CALLS = new Set(['LookUp', 'Filter', 'CountRows', 'Sum'])
const WRITE_CALLS = new Set(['Patch', 'SubmitForm', 'Remove', 'RemoveIf', 'UpdateIf'])
const ERROR_CALLS = new Set(['IfError', 'IsError', 'Errors', 'IsBlankOrError', 'Error'])
const ONSTART_DATA_CALLS = new Set(['Set', 'Collect', 'ClearCollect', 'LookUp', 'Filter', 'Patch', 'Refresh'])
const BEHAVIOR_PROPERTIES = new Set(['OnStart', 'OnVisible', 'OnSelect', 'OnChange', 'OnSuccess', 'OnFailure'])
const INTERACTIVE_TEMPLATES = new Set(['icon', 'image', 'rectangle', 'circle', 'shape', 'htmltext'])
const SQL_PATTERNS: RegExp[] = [/\bSELECT\b.{0,200}\bFROM\b/i, /\bINSERT\s+INTO\b/i, /\bDELETE\s+FROM\b/i, /\bUPDATE\b.{0,100}\bSET\b/i, /\bDROP\s+TABLE\b/i]

const COLOR_PROPERTY = /(?:Color|Fill)$/

function locationFor(app: string, control: ParsedControl, property?: string): FindingLocation {
  return { app, screen: control.screen, control: control.name === control.screen ? undefined : control.name, property }
}

function increment(record: Record<string, number>, key: string, by = 1): void {
  record[key] = (record[key] ?? 0) + by
}

function topN<T>(values: T[], key: (value: T) => number, count: number): T[] {
  return [...values].sort((a, b) => key(b) - key(a)).slice(0, count)
}

function emptyStats(): FormulaStats {
  return { formulaCount: 0, totalCharacters: 0, longest: [], mostComplex: [], maxNestingDepth: 0, functionUsage: {} }
}

function sortedUsage(usage: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(usage).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 60))
}

interface FormulaRecord {
  control: ParsedControl
  property: string
  location: string
  text: string
  facts: FormulaFacts
}

function singleIdentifier(facts: FormulaFacts, argument: { start: number; end: number }): string | null {
  if (argument.end - argument.start !== 1) return null
  const token = facts.tokens[argument.start]
  return token?.kind === 'id' ? token.text : null
}

function precedingName(facts: FormulaFacts, tokenIndex: number): string | undefined {
  for (let i = tokenIndex - 1; i >= 0 && i >= tokenIndex - 4; i -= 1) {
    const token = facts.tokens[i]
    if (token.kind === 'id') return token.text
    if (token.kind === 'str') return token.text.length <= 40 ? token.text : undefined
  }
  return undefined
}

function evaluateFormula(
  appName: string,
  record: FormulaRecord,
  dataSources: Set<string>,
  out: AnalysisFinding[],
): void {
  const { control, property, facts } = record
  const where = locationFor(appName, control, property)
  const isApp = control.style === 'app'

  // FX-DELEG-001 and FX-DELEG-002 need a known data source as the first argument.
  for (const call of facts.calls) {
    if (QUERY_FUNCTIONS.has(call.name)) {
      const args = callArguments(facts, call)
      const source = args[0] ? singleIdentifier(facts, args[0]) : null
      if (source && dataSources.has(source)) {
        for (const inner of descendantCalls(facts, call)) {
          if (!NON_DELEGABLE.has(inner.name)) continue
          out.push(makeFinding('FX-DELEG-001', where, {
            confidence: inner.name === 'Text' ? 'low' : 'medium',
            evidence: `${inner.name}() inside ${call.name}() on a data source`,
          }))
        }
      }
    }
    if (call.name === 'Collect' || call.name === 'ClearCollect') {
      const args = callArguments(facts, call)
      const source = args[1] ? singleIdentifier(facts, args[1]) : null
      if (source && dataSources.has(source)) {
        out.push(makeFinding('FX-DELEG-002', where, { evidence: `${call.name}() copies a whole data source` }))
      }
    }
  }

  // App.OnStart
  if (isApp && property === 'OnStart' && facts.tokens.length > 0) {
    const usage = Object.keys(facts.functionUsage)
    if (usage.some((name) => ONSTART_DATA_CALLS.has(name))) {
      out.push(makeFinding('FX-PERF-001', where, { evidence: `${facts.statements.length} statement(s) in OnStart` }))
    }
    if (usage.includes('Navigate')) out.push(makeFinding('FX-PERF-002', where))
  }

  // FX-PERF-003: several collections loaded without Concurrent.
  if (BEHAVIOR_PROPERTIES.has(property) && !facts.functionUsage.Concurrent) {
    let loads = 0
    for (const statement of facts.statements) {
      const first = facts.calls.find((call) => call.nameIndex >= statement.start && call.nameIndex < statement.end)
      if (!first || (first.name !== 'Collect' && first.name !== 'ClearCollect')) continue
      const args = callArguments(facts, first)
      const referencesSource = facts.tokens
        .slice(args[1]?.start ?? statement.start, args[1]?.end ?? statement.end)
        .some((token) => token.kind === 'id' && dataSources.has(token.text))
      if (referencesSource) loads += 1
    }
    if (loads >= 2) out.push(makeFinding('FX-PERF-003', where, { evidence: `${loads} collections loaded in sequence` }))
  }

  // FX-PERF-004: per-row data calls inside a gallery template.
  if (control.insideGallery) {
    for (const call of facts.calls) {
      if (!GALLERY_CALLS.has(call.name)) continue
      const args = callArguments(facts, call)
      const source = args[0] ? singleIdentifier(facts, args[0]) : null
      if (source && dataSources.has(source)) {
        out.push(makeFinding('FX-PERF-004', where, { evidence: `${call.name}() runs for each row` }))
      }
    }
  }

  // FX-PERF-005: the same expensive call written three or more times.
  const repeats = new Map<string, number>()
  for (const call of facts.calls) {
    if (!REPEAT_CALLS.has(call.name)) continue
    const key = facts.tokens.slice(call.nameIndex, call.close + 1).map((token) => token.text).join('\u0001')
    repeats.set(key, (repeats.get(key) ?? 0) + 1)
  }
  for (const [key, count] of repeats) {
    if (count >= THRESHOLDS.repeatedCalls) {
      out.push(makeFinding('FX-PERF-005', where, { evidence: `${key.split('\u0001')[0]}() repeated ${count} times` }))
    }
  }

  if (facts.maxIfDepth >= THRESHOLDS.nestedIfDepth) {
    out.push(makeFinding('FX-READ-001', where, { evidence: `If nested ${facts.maxIfDepth} levels deep` }))
  }
  if (facts.length > THRESHOLDS.longFormulaChars) {
    out.push(makeFinding('FX-READ-002', where, { evidence: `${facts.length.toLocaleString('en-US')} characters` }))
  }

  // FX-ERR-001: writes with no error handling in the same formula.
  if (BEHAVIOR_PROPERTIES.has(property)) {
    const writes = facts.calls.filter((call) => {
      if (!WRITE_CALLS.has(call.name)) return false
      if (call.name === 'SubmitForm') return true
      const args = callArguments(facts, call)
      const source = args[0] ? singleIdentifier(facts, args[0]) : null
      return Boolean(source && dataSources.has(source))
    })
    const hasHandling = Object.keys(facts.functionUsage).some((name) => ERROR_CALLS.has(name))
    if (writes.length > 0 && !hasHandling) {
      out.push(makeFinding('FX-ERR-001', where, { evidence: `${writes[0].name}() without IfError or IsError` }))
    }
  }

  // String literals: secrets, cleartext URLs, environment-specific values, SQL text.
  const literalKinds = new Map<LiteralKind, number>()
  let secretLiterals = 0
  for (const literal of facts.strings) {
    if (literal.value.length === 0 || literal.value.length > 4096) continue
    if (isSecretLiteral(literal.value, precedingName(facts, literal.tokenIndex))) {
      secretLiterals += 1
      continue
    }
    const kind = classifyEnvironmentLiteral(literal.value)
    if (kind === 'insecure-url') out.push(makeFinding('FX-SEC-002', where, { evidence: 'cleartext URL literal' }))
    else if (kind) literalKinds.set(kind, (literalKinds.get(kind) ?? 0) + 1)
  }
  if (secretLiterals > 0) {
    out.push(makeFinding('FX-SEC-001', where, { evidence: 'secret-like literal found (value not shown)', occurrences: secretLiterals }))
  }
  for (const [kind, count] of literalKinds) {
    out.push(makeFinding('FX-ENV-001', where, { evidence: `${count} ${LITERAL_LABELS[kind]} literal(s)`, occurrences: 1 }))
  }

  const usesConcatenation = facts.tokens.some((token) => token.kind === 'op' && token.text.includes('&')) || Boolean(facts.functionUsage.Concat)
  if (usesConcatenation && facts.strings.some((literal) => literal.value.length < 2000 && SQL_PATTERNS.some((pattern) => pattern.test(literal.value)))) {
    out.push(makeFinding('FX-SEC-003', where, { evidence: 'SQL text concatenated with other values' }))
  }
}

function numericLiteral(text: string | undefined): number | null {
  if (!text) return null
  const value = Number(text.trim().replace(/^=/, ''))
  return Number.isFinite(value) ? value : null
}

function evaluateControlRules(appName: string, control: ParsedControl, out: AnalysisFinding[]): void {
  const where = locationFor(appName, control)
  const tabIndex = numericLiteral(control.formulas.TabIndex)
  if (tabIndex !== null && tabIndex > 0) {
    out.push(makeFinding('FX-ACC-002', { ...where, property: 'TabIndex' }, { evidence: `TabIndex is ${tabIndex}` }))
  }
  const template = control.templateName
  if (template && INTERACTIVE_TEMPLATES.has(template) && control.formulas.OnSelect && !control.formulas.AccessibleLabel) {
    out.push(makeFinding('FX-ACC-001', { ...where, property: 'AccessibleLabel' }, { evidence: `${template} with OnSelect and no AccessibleLabel` }))
  }
}

interface ColorUse { color: Rgba; property: string }

function analyzeTheme(
  appName: string,
  records: FormulaRecord[],
  controls: ParsedControl[],
  themes: Record<string, unknown> | null,
  out: AnalysisFinding[],
): ThemeAnalysis {
  const palette = new Map<string, { count: number; properties: Set<string> }>()
  const fontFamilies: Record<string, number> = {}
  const fontSizes: Record<string, number> = {}
  const contrast: ContrastPair[] = []
  let hardCoded = 0
  let themed = 0
  let skipped = 0

  const byControl = new Map<ParsedControl, Map<string, string>>()
  for (const record of records) {
    const entry = byControl.get(record.control) ?? new Map<string, string>()
    entry.set(record.property, record.text)
    byControl.set(record.control, entry)
  }

  for (const [control, properties] of byControl) {
    const colors = new Map<string, ColorUse | 'unknown' | 'transparent'>()
    for (const [property, text] of properties) {
      if (COLOR_PROPERTY.test(property)) {
        const parsed = parseColorFormula(text)
        if (parsed.kind === 'literal') {
          hardCoded += 1
          const hex = toHex(parsed.color)
          const entry = palette.get(hex) ?? { count: 0, properties: new Set<string>() }
          entry.count += 1
          entry.properties.add(property)
          palette.set(hex, entry)
          colors.set(property, parsed.color.a >= 1 ? { color: parsed.color, property } : 'transparent')
        } else if (parsed.kind === 'unknown-name') {
          colors.set(property, 'unknown')
        } else if (text.trim()) {
          themed += 1
        }
      }
      if (property === 'Font') {
        const facts = scanFormula(text)
        const family = facts.tokens.length === 3 && facts.tokens[0].text === 'Font' ? facts.tokens[2].text : facts.strings[0]?.value
        if (family) increment(fontFamilies, family)
      }
      if (property === 'Size') {
        const size = numericLiteral(text)
        if (size !== null) increment(fontSizes, String(size))
      }
    }

    const size = numericLiteral(properties.get('Size'))
    const bold = /Bold/.test(properties.get('FontWeight') ?? '')
    const pairs: [string, string][] = [['Color', 'Fill'], ['HoverColor', 'HoverFill'], ['PressedColor', 'PressedFill']]
    for (const [foregroundProperty, backgroundProperty] of pairs) {
      const foreground = colors.get(foregroundProperty)
      const background = colors.get(backgroundProperty)
      if (foreground === undefined || background === undefined) {
        if ((foreground !== undefined) !== (background !== undefined) && (properties.has(foregroundProperty) && properties.has(backgroundProperty))) skipped += 1
        continue
      }
      if (typeof foreground === 'string' || typeof background === 'string') { skipped += 1; continue }
      const ratio = contrastRatio(foreground.color, background.color)
      const minimum = minimumContrast(size, bold)
      const location = `${locationFor(appName, control, `${foregroundProperty}/${backgroundProperty}`).screen} > ${control.name} > ${foregroundProperty}/${backgroundProperty}`
      const pair: ContrastPair = {
        location, foreground: toHex(foreground.color), background: toHex(background.color), ratio, minimum, passes: ratio >= minimum,
      }
      contrast.push(pair)
      if (!pair.passes) {
        out.push(makeFinding('TH-CONTRAST-001', locationFor(appName, control, `${foregroundProperty}/${backgroundProperty}`), {
          evidence: `${pair.foreground} on ${pair.background}: ${ratio}:1 (minimum ${minimum}:1)`,
        }))
      }
    }
  }

  const customThemes = Array.isArray(themes?.CustomThemes) ? themes.CustomThemes.length : 0
  const classic = controls.filter((control) => control.style === 'classic').length
  const pcf = controls.filter((control) => control.style === 'pcf').length

  const paletteEntries: PaletteEntry[] = [...palette.entries()]
    .map(([hex, value]) => ({ hex, count: value.count, properties: [...value.properties].sort() }))
    .sort((a, b) => b.count - a.count || a.hex.localeCompare(b.hex))
    .slice(0, 24)

  const total = hardCoded + themed
  if (hardCoded >= THRESHOLDS.hardCodedColorsMinimum && total > 0 && hardCoded / total >= THRESHOLDS.hardCodedColorShare) {
    out.push(makeFinding('TH-COLOR-001', { app: appName }, { evidence: `${hardCoded} of ${total} color properties are literals` }))
  }
  if (classic + pcf >= THRESHOLDS.classicMinimumControls && classic / (classic + pcf) > 0.5) {
    out.push(makeFinding('TH-CLASSIC-001', { app: appName }, { evidence: `${classic} classic and ${pcf} PCF-based control(s)` }))
  }
  if (Object.keys(fontFamilies).length > THRESHOLDS.fontFamilies || Object.keys(fontSizes).length > THRESHOLDS.fontSizes) {
    out.push(makeFinding('TH-FONT-001', { app: appName }, {
      evidence: `${Object.keys(fontFamilies).length} font families, ${Object.keys(fontSizes).length} font sizes`,
    }))
  }

  const currentTheme = typeof themes?.CurrentTheme === 'string' ? themes.CurrentTheme : undefined
  return {
    currentTheme,
    customThemeCount: customThemes,
    classicControls: classic,
    pcfControls: pcf,
    hardCodedColors: hardCoded,
    themedColors: themed,
    palette: paletteEntries,
    fontFamilies,
    fontSizes,
    contrast: contrast.sort((a, b) => a.ratio - b.ratio).slice(0, 200),
    contrastSkipped: skipped,
  }
}

export interface CanvasAppAnalysis {
  summary: CanvasAppSummary
  findings: AnalysisFinding[]
  /** Watched terms (for example environment variable names) found in this app. */
  referencedTerms: Set<string>
}

export interface CanvasAnalysisOptions {
  /** Lowercase terms to look for in formulas. */
  watchTerms?: string[]
}

/** Analyzes a parsed Canvas App model. Exposed for tests. */
export function analyzeParsedApp(path: string, app: ParsedCanvasApp, options: CanvasAnalysisOptions = {}): CanvasAppAnalysis {
  const findings: AnalysisFinding[] = []
  const appName = app.name
  const dataSources = new Set(app.dataSources.map((source) => source.name))
  const records: FormulaRecord[] = []
  const goodPractices = new Set<string>()
  const watch = new Set(options.watchTerms ?? [])
  const referencedTerms = new Set<string>()

  const total = emptyStats()
  const perScreen = new Map<string, { stats: FormulaStats; controls: number }>()
  const allFormulas: { location: string; characters: number; score: number; depth: number }[] = []
  const templates: Record<string, number> = {}
  const controlsPerScreen: Record<string, number> = {}
  let setCalls = 0

  for (const control of app.controls) {
    if (control.style !== 'screen' && control.style !== 'app') {
      increment(controlsPerScreen, control.screen)
      if (control.templateName) increment(templates, control.templateName)
    }
    evaluateControlRules(appName, control, findings)

    for (const [property, text] of Object.entries(control.formulas)) {
      if (!text.trim()) continue
      const facts = scanFormula(text)
      const location = [control.screen, control.name === control.screen ? '' : control.name, property].filter(Boolean).join(' > ')
      const record: FormulaRecord = { control, property, location, text, facts }
      records.push(record)

      if (watch.size > 0) {
        for (const id of facts.identifiers) {
          const lowered = id.toLowerCase()
          if (watch.has(lowered)) referencedTerms.add(lowered)
        }
        for (const literal of facts.strings) {
          if (literal.value.length > 2_048) continue
          const lowered = literal.value.toLowerCase()
          for (const term of watch) if (lowered.includes(term)) referencedTerms.add(term)
        }
      }
      const scope = perScreen.get(control.screen) ?? { stats: emptyStats(), controls: 0 }
      perScreen.set(control.screen, scope)
      for (const stats of [total, scope.stats]) {
        stats.formulaCount += 1
        stats.totalCharacters += facts.length
        stats.maxNestingDepth = Math.max(stats.maxNestingDepth, facts.maxDepth)
        for (const [name, count] of Object.entries(facts.functionUsage)) increment(stats.functionUsage, name, count)
      }
      allFormulas.push({ location, characters: facts.length, score: facts.complexity, depth: facts.maxDepth })
      setCalls += (facts.functionUsage.Set ?? 0) + (facts.functionUsage.UpdateContext ?? 0)

      if (facts.functionUsage.Concurrent) goodPractices.add('Uses Concurrent() to parallelize independent calls')
      if (facts.functionUsage.With) goodPractices.add('Uses With() to scope intermediate values')
      if (facts.functionUsage.IfError || facts.functionUsage.Trace) goodPractices.add('Uses IfError()/Trace() for error handling')
      if (control.style === 'app' && property === 'StartScreen') goodPractices.add('Uses App.StartScreen to choose the first screen')
      if (control.style === 'app' && property === 'Formulas') goodPractices.add('Uses named formulas in App.Formulas')

      evaluateFormula(appName, record, dataSources, findings)
    }
  }

  if (setCalls > THRESHOLDS.setCallsPerApp) {
    findings.push(makeFinding('FX-STATE-001', { app: appName }, { evidence: `${setCalls} Set/UpdateContext calls` }))
  }

  const layout = readLayoutInfo(app)
  const engine = readEngineInfo(app)
  const previewFlags = readPreviewFlags(app)
  if (previewFlags.length > 0) {
    findings.push(makeFinding('ENG-001', { app: appName }, {
      evidence: `${previewFlags.length} flag(s): ${previewFlags.slice(0, 12).join(', ')}${previewFlags.length > 12 ? ', ...' : ''}`,
    }))
  }
  if (layout.dataRowLimit !== undefined && layout.dataRowLimit > THRESHOLDS.defaultDataRowLimit) {
    findings.push(makeFinding('PERF-001', { app: appName }, { evidence: `Data row limit is ${layout.dataRowLimit}` }))
  }
  const layoutFlags: string[] = []
  if (layout.scaleToFit === true) layoutFlags.push('Scale to fit is on')
  if (layout.lockOrientation === true) layoutFlags.push('Lock orientation is on')
  if (layoutFlags.length > 0) findings.push(makeFinding('TH-LAYOUT-001', { app: appName }, { evidence: layoutFlags.join(', ') }))

  const mediaTotal = app.media.reduce((sum, asset) => sum + asset.bytes, 0)
  const largeMedia = app.media.filter((asset) => asset.bytes >= THRESHOLDS.mediaFileBytes)
  if (largeMedia.length > 0 || mediaTotal > THRESHOLDS.mediaTotalBytes) {
    findings.push(makeFinding('PERF-002', { app: appName }, {
      evidence: `${app.media.length} media file(s), ${(mediaTotal / 1024 / 1024).toFixed(1)} MB total, ${largeMedia.length} of 1 MB or more`,
    }))
  }
  for (const [screen, count] of Object.entries(controlsPerScreen)) {
    if (count > THRESHOLDS.controlsPerScreen) {
      findings.push(makeFinding('PERF-003', { app: appName, screen }, { evidence: `${count} controls` }))
    }
  }
  if (app.dataSources.length > THRESHOLDS.dataSourcesPerApp) {
    findings.push(makeFinding('PERF-004', { app: appName }, { evidence: `${app.dataSources.length} data sources` }))
  }

  const theme = analyzeTheme(appName, records, app.controls, app.themes, findings)

  total.longest = topN(allFormulas, (item) => item.characters, 5).map((item) => ({ location: item.location, characters: item.characters }))
  total.mostComplex = topN(allFormulas, (item) => item.score, 5).map((item) => ({ location: item.location, score: item.score, depth: item.depth }))
  total.functionUsage = sortedUsage(total.functionUsage)

  const screenStats: ScreenStats[] = [...perScreen.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([screen, scope]) => {
    const forScreen = allFormulas.filter((item) => item.location.startsWith(`${screen} > `) || item.location === screen)
    return {
      ...scope.stats,
      screen,
      controlCount: controlsPerScreen[screen] ?? 0,
      longest: topN(forScreen, (item) => item.characters, 3).map((item) => ({ location: item.location, characters: item.characters })),
      mostComplex: topN(forScreen, (item) => item.score, 3).map((item) => ({ location: item.location, score: item.score, depth: item.depth })),
      functionUsage: sortedUsage(scope.stats.functionUsage),
    }
  })

  const summary: CanvasAppSummary = {
    path,
    name: appName,
    version: engine.docVersion,
    screens: app.screens,
    dataSources: app.dataSources.map((source) => source.name),
    connections: app.connections,
    formulasAnalyzed: total.formulaCount,
    goodPractices: [...goodPractices].sort(),
    error: app.error,
    engine,
    previewFlags,
    layout,
    formulaStats: total,
    screenStats,
    controlStats: {
      total: Object.values(controlsPerScreen).reduce((sum, count) => sum + count, 0),
      perScreen: controlsPerScreen,
      templates: sortedUsage(templates),
    },
    theme,
    media: {
      count: app.media.length,
      totalBytes: mediaTotal,
      largest: topN(app.media, (asset) => asset.bytes, 5),
    },
    packageBytes: app.packageBytes,
    partial: app.partial,
  }
  return { summary, findings, referencedTerms }
}

/** Analyzes one Canvas App archive. */
export function analyzeCanvasApp(path: string, buffer: Buffer, options: CanvasAnalysisOptions = {}): CanvasAppAnalysis {
  return analyzeParsedApp(path, parseCanvasApp(path, buffer), options)
}

/** Analyzes every Canvas App archive found in a solution. */
export function analyzeCanvasApps(
  archives: Record<string, Buffer>,
  options: CanvasAnalysisOptions = {},
): { apps: CanvasAppSummary[]; findings: AnalysisFinding[]; referencedTerms: Map<string, Set<string>> } {
  const apps: CanvasAppSummary[] = []
  const findings: AnalysisFinding[] = []
  const referencedTerms = new Map<string, Set<string>>()
  for (const [path, buffer] of Object.entries(archives)) {
    const result = analyzeCanvasApp(path, buffer, options)
    apps.push(result.summary)
    findings.push(...result.findings)
    referencedTerms.set(result.summary.name, result.referencedTerms)
  }
  return { apps, findings, referencedTerms }
}
