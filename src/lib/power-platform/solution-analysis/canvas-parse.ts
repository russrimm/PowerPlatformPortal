import { MSAPP_ZIP_LIMITS, openSafeZip, ZipLimitError } from './safe-zip'
import type { CanvasEngineInfo, CanvasLayoutInfo, MediaAsset } from './types'

/**
 * Reads a Canvas App (`.msapp`) package into a neutral model.
 *
 * Layouts handled (all read from the package, nothing is executed):
 *  - packed:   `Controls/<n>.json` with a `TopParent` control tree, plus
 *              `Header.json`, `Properties.json`, `Themes.json`,
 *              `References/DataSources.json` and `Connections/Connections.json`
 *  - unpacked: `Src/<Screen>.json` (same tree) and `CanvasManifest.json`
 *  - YAML:     `Src/<Screen>.fx.yaml` (`Name As template:`) and
 *              `Src/<Screen>.pa.yaml` / `App.pa.yaml` (`Properties:` blocks)
 *
 * The packed field names (`DocVersion`, `MinVersionToLoad`,
 * `AppPreviewFlagsKey`, `DocumentLayout*`, `DefaultConnectedDataSourceMaxGetRowsCount`,
 * `Rules[].InvariantScript`, `Template.Id`) follow the MIT-licensed Power Apps
 * language tooling schema classes. Unknown fields are ignored.
 */

export type ControlStyle = 'classic' | 'pcf' | 'component' | 'screen' | 'app' | 'unknown'

export interface ParsedControl {
  name: string
  screen: string
  templateName?: string
  templateId?: string
  style: ControlStyle
  insideGallery: boolean
  /** Property name to formula text, as stored (no leading `=`). */
  formulas: Record<string, string>
}

export interface ParsedDataSource {
  name: string
  type?: string
  apiId?: string
}

export interface ParsedCanvasApp {
  name: string
  header: Record<string, unknown> | null
  properties: Record<string, unknown> | null
  themes: Record<string, unknown> | null
  controls: ParsedControl[]
  screens: string[]
  dataSources: ParsedDataSource[]
  connections: string[]
  media: MediaAsset[]
  packageBytes: number
  warnings: string[]
  /** Reason the model is incomplete (limits reached). */
  partial?: string
  error?: string
}

const MAX_JSON_CHARS = 8 * 1024 * 1024
const MAX_TREE_DEPTH = 64
const MAX_CONTROLS = 60_000
const MAX_FORMULAS_PER_CONTROL = 400
const MAX_FORMULAS = 120_000
const MAX_YAML_LINES = 400_000
const MEDIA_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'bmp', 'webp', 'avif', 'ico', 'mp4', 'mov', 'wav', 'mp3', 'm4a', 'pdf',
])

/** Properties that are stored as plain strings in some unpacked layouts. */
const DIRECT_FORMULA_PROPERTIES = new Set([
  'OnSelect', 'OnVisible', 'OnHidden', 'OnStart', 'OnChange', 'OnCheck', 'OnUncheck', 'OnSuccess',
  'OnFailure', 'OnReset', 'OnTimerEnd', 'OnTimerStart', 'Items', 'Default', 'DefaultSelectedItems',
  'Text', 'DisplayMode', 'Visible', 'Fill', 'Color', 'Update', 'StartScreen', 'Formulas',
])

function safeJson(text: string): Record<string, unknown> | null {
  if (text.length > MAX_JSON_CHARS) return null
  try {
    const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function normalizeTemplateName(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const withoutVersion = raw.split('@')[0]
  return withoutVersion.replace(/^classic\//i, '').trim().toLowerCase() || undefined
}

function styleFor(templateId: string | undefined, templateName: string | undefined, depth: number, isDefinition: boolean): ControlStyle {
  if (isDefinition) return 'component'
  const id = (templateId ?? '').toLowerCase()
  if (id.endsWith('/powercontrol') || id.endsWith('/pcfcontrol')) return 'pcf'
  if (depth === 0 && (id.endsWith('/screen') || templateName === 'screen')) return 'screen'
  if (depth === 0 && (id.endsWith('/appinfo') || templateName === 'appinfo')) return 'app'
  if (id) return 'classic'
  return 'unknown'
}

function isGalleryTemplate(templateName: string | undefined, templateId: string | undefined): boolean {
  return /gallery/i.test(templateName ?? '') || /gallery/i.test(templateId ?? '')
}

interface WalkState {
  controls: ParsedControl[]
  formulaCount: number
  partial?: string
}

function walkControl(
  node: unknown,
  screen: string,
  depth: number,
  insideGallery: boolean,
  state: WalkState,
): void {
  const record = asRecord(node)
  if (!record || depth > MAX_TREE_DEPTH) return
  if (state.controls.length >= MAX_CONTROLS) {
    state.partial = `Stopped after ${MAX_CONTROLS} controls.`
    return
  }

  const name = asString(record.Name) ?? ''
  const template = asRecord(record.Template)
  const templateId = asString(template?.Id)
  const templateName = normalizeTemplateName(asString(template?.Name))
  const style = styleFor(templateId, templateName, depth, template?.IsComponentDefinition === true)
  const screenName = depth === 0 ? name || screen : screen

  const formulas: Record<string, string> = {}
  let count = 0
  const rules = Array.isArray(record.Rules) ? record.Rules : []
  for (const rule of rules) {
    const entry = asRecord(rule)
    if (!entry) continue
    const property = asString(entry.Property)
    const script = asString(entry.InvariantScript) ?? asString(entry.Script)
    if (!property || script === undefined || count >= MAX_FORMULAS_PER_CONTROL) continue
    formulas[property] = script
    count += 1
  }
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string' && DIRECT_FORMULA_PROPERTIES.has(key) && !(key in formulas) && count < MAX_FORMULAS_PER_CONTROL) {
      formulas[key] = value
      count += 1
    }
  }

  state.formulaCount += count
  if (state.formulaCount > MAX_FORMULAS) {
    state.partial = `Stopped after ${MAX_FORMULAS} formulas.`
    return
  }

  if (name || Object.keys(formulas).length > 0) {
    state.controls.push({
      name: name || '(unnamed)',
      screen: screenName,
      templateName,
      templateId,
      style,
      insideGallery,
      formulas,
    })
  }

  const childGallery = insideGallery || isGalleryTemplate(templateName, templateId)
  const children = Array.isArray(record.Children) ? record.Children : []
  for (const child of children) walkControl(child, screenName, depth + 1, childGallery, state)
}

interface YamlFrame {
  indent: number
  key: string
  template?: string
  isControl: boolean
  /** Declared with `Name As template:`, so its properties are direct children. */
  direct?: boolean
}

function splitKey(line: string): { key: string; value: string } | null {
  let text = line.trim()
  if (text.startsWith('- ')) text = text.slice(2).trim()
  if (!text || text.startsWith('#')) return null

  // Quoted keys can contain colons.
  if (text.startsWith("'") || text.startsWith('"')) {
    const quote = text[0]
    let end = 1
    while (end < text.length) {
      if (text[end] === quote) {
        if (text[end + 1] === quote) { end += 2; continue }
        break
      }
      end += 1
    }
    const rest = text.slice(end + 1).trimStart()
    if (!rest.startsWith(':')) return null
    return { key: text.slice(1, end), value: rest.slice(1).trim() }
  }

  const colon = text.indexOf(':')
  if (colon <= 0) return null
  const key = text.slice(0, colon).trim()
  if (/\s/.test(key) && !/\sAs\s/.test(key)) return null
  return { key, value: text.slice(colon + 1).trim() }
}

/**
 * Tolerant scanner for Power Fx YAML. It recovers controls and their
 * `Property: =formula` pairs without a general YAML parser, because formulas
 * contain `:` and block syntax that trips general parsers.
 */
export function parsePowerFxYaml(source: string, fileHint: string): ParsedControl[] {
  const lines = source.split(/\r?\n/)
  if (lines.length > MAX_YAML_LINES) lines.length = MAX_YAML_LINES
  const controls = new Map<string, ParsedControl>()
  const stack: YamlFrame[] = []
  const screenFallback = fileHint

  const finish = (controlKey: string, control: ParsedControl, property: string, parts: string[]) => {
    const joined = parts.join('\n').trim()
    const formula = joined.startsWith('=') ? joined.slice(1) : joined
    if (!formula || Object.keys(control.formulas).length >= MAX_FORMULAS_PER_CONTROL) return
    control.formulas[property] = formula
    controls.set(controlKey, control)
  }

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]
    if (!raw.trim() || raw.trim().startsWith('#')) continue
    const leading = raw.length - raw.trimStart().length
    const isItem = raw.trimStart().startsWith('- ')
    const indent = leading + (isItem ? 2 : 0)

    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop()

    const parsed = splitKey(raw)
    if (!parsed) continue
    const { key, value } = parsed

    // `Name As template:` declares a control (unpacked `.fx.yaml`).
    const declaration = /^([A-Za-z_][\w]*)\s+As\s+([\w.]+)/.exec(key)
    if (declaration) {
      stack.push({ indent, key: declaration[1], template: declaration[2], isControl: true, direct: true })
      continue
    }

    if (key === 'Control') {
      const top = stack[stack.length - 1]
      if (top) { top.template = value; top.isControl = true }
      continue
    }

    const top = stack[stack.length - 1]
    if (key === 'Properties' && value === '') {
      stack.push({ indent, key, isControl: false })
      continue
    }

    const inPropertiesBlock = top?.key === 'Properties'
    const propertyOwner = inPropertiesBlock ? stack[stack.length - 2] : top?.direct ? top : undefined
    if (!propertyOwner) {
      // A structural key such as Screens, Children, App or a screen or control name.
      stack.push({ indent, key, isControl: false })
      continue
    }

    // Property line: gather continuation lines that are indented deeper.
    const parts: string[] = []
    if (value && !/^[|>][+-]?$/.test(value)) parts.push(value)
    let next = index + 1
    while (next < lines.length) {
      const candidate = lines[next]
      if (!candidate.trim()) { parts.push(''); next += 1; continue }
      const candidateIndent = candidate.length - candidate.trimStart().length
      if (candidateIndent <= indent) break
      parts.push(candidate.trim())
      next += 1
    }
    index = next - 1

    const path = stack.map((frame) => frame.key)
    const screensAt = path.indexOf('Screens')
    const screen = screensAt >= 0 && path[screensAt + 1]
      ? path[screensAt + 1]
      : path.includes('App') ? 'App' : (path[0] ?? screenFallback)
    const ownerName = propertyOwner.key
    const controlKey = `${screen}\u0000${path.slice(0, inPropertiesBlock ? -1 : undefined).join('/')}`
    const template = normalizeTemplateName(propertyOwner.template)
    const control: ParsedControl = controls.get(controlKey) ?? {
      name: ownerName,
      screen,
      templateName: template,
      templateId: propertyOwner.template,
      style: ownerName === 'App' ? 'app'
        : screensAt >= 0 && path[screensAt + 1] === ownerName ? 'screen'
          : propertyOwner.template?.toLowerCase().startsWith('classic/') ? 'classic'
            : propertyOwner.template && /^[A-Za-z]+@[\d.]+$/.test(propertyOwner.template) ? 'pcf'
              : propertyOwner.template ? 'classic' : 'unknown',
      insideGallery: stack.some((frame) => isGalleryTemplate(normalizeTemplateName(frame.template), frame.template) && frame !== propertyOwner),
      formulas: {},
    }
    finish(controlKey, control, key, parts)
  }

  return [...controls.values()]
}

function connectionNames(value: unknown): string[] {
  const record = asRecord(value)
  if (!record) return []
  const names: string[] = []
  for (const [key, entry] of Object.entries(record)) {
    const item = asRecord(entry)
    const reference = asRecord(item?.connectionRef)
    names.push(asString(item?.displayName) ?? asString(reference?.displayName) ?? key)
  }
  return names
}

function parseDoubleEncoded(value: unknown): Record<string, unknown> | null {
  return typeof value === 'string' && value.length > 0 ? safeJson(value) : asRecord(value)
}

function readDataSources(value: Record<string, unknown> | null): ParsedDataSource[] {
  const list = Array.isArray(value?.DataSources) ? value.DataSources : []
  const result: ParsedDataSource[] = []
  for (const item of list) {
    const record = asRecord(item)
    const name = asString(record?.Name)
    if (name) result.push({ name, type: asString(record?.Type), apiId: asString(record?.ApiId) })
  }
  return result
}

/** Parses one `.msapp` archive. Never throws for hostile content; reports `error` or `partial`. */
export function parseCanvasApp(path: string, buffer: Buffer): ParsedCanvasApp {
  const base = (path.split('/').pop() ?? path).replace(/\.msapp$/i, '')
  const app: ParsedCanvasApp = {
    name: base,
    header: null,
    properties: null,
    themes: null,
    controls: [],
    screens: [],
    dataSources: [],
    connections: [],
    media: [],
    packageBytes: buffer.length,
    warnings: [],
  }

  let zip
  try {
    zip = openSafeZip(buffer, MSAPP_ZIP_LIMITS)
  } catch (error) {
    app.error = error instanceof ZipLimitError ? error.message : 'The Canvas App archive could not be read.'
    return app
  }
  app.warnings.push(...zip.warnings)
  if (zip.partial) app.partial = 'Some package entries were skipped because of size or safety limits.'

  const state: WalkState = { controls: [], formulaCount: 0 }
  const screenNames = new Set<string>()
  const connections = new Set<string>()
  const dataSources = new Map<string, ParsedDataSource>()
  let unreadable = 0

  for (const entry of zip.entries) {
    if (entry.isDirectory) continue
    const lower = entry.name.toLowerCase()
    const file = lower.split('/').pop() ?? lower
    const extension = file.includes('.') ? file.slice(file.lastIndexOf('.') + 1) : ''

    if (MEDIA_EXTENSIONS.has(extension) && (lower.startsWith('assets/') || lower.startsWith('resources/'))) {
      app.media.push({ path: entry.name, bytes: entry.size })
      continue
    }

    const isControlJson = extension === 'json' && (lower.startsWith('controls/') || lower.startsWith('src/'))
    const isYaml = lower.endsWith('.fx.yaml') || lower.endsWith('.pa.yaml')
    const wanted =
      file === 'header.json' || file === 'properties.json' || file === 'themes.json' ||
      file === 'canvasmanifest.json' || file === 'datasources.json' || file === 'connections.json' ||
      isControlJson || isYaml
    if (!wanted) continue

    let text: string
    try {
      text = entry.read().toString('utf8')
    } catch (error) {
      unreadable += 1
      if (error instanceof ZipLimitError) app.partial = app.partial ?? error.message
      continue
    }

    if (isYaml) {
      const hint = (entry.name.split('/').pop() ?? entry.name).replace(/\.(fx|pa)\.yaml$/i, '')
      for (const control of parsePowerFxYaml(text, hint)) {
        state.controls.push(control)
        if (control.style === 'screen') screenNames.add(control.name)
        else if (control.screen && control.screen !== 'App') screenNames.add(control.screen)
      }
      continue
    }

    const json = safeJson(text)
    if (!json) { unreadable += 1; continue }

    if (file === 'header.json') { app.header = json; continue }
    if (file === 'properties.json') { app.properties = json; continue }
    if (file === 'themes.json') { app.themes = json; continue }
    if (file === 'canvasmanifest.json') {
      app.header = app.header ?? asRecord(json.Header)
      app.properties = app.properties ?? asRecord(json.Properties)
      continue
    }
    if (file === 'datasources.json') {
      for (const source of readDataSources(json)) dataSources.set(source.name, source)
      continue
    }
    if (file === 'connections.json') {
      for (const name of connectionNames(json)) connections.add(name)
      continue
    }

    const top = asRecord(json.TopParent)
    if (top) {
      const before = state.controls.length
      const label = asString(top.Name) ?? (entry.name.split('/').pop() ?? entry.name).replace(/\.json$/i, '')
      walkControl(top, label, 0, false, state)
      const first = state.controls[before]
      if (first && first.style === 'screen') screenNames.add(first.name)
      else if (first && first.style !== 'app' && first.style !== 'component') screenNames.add(first.screen)
    }
  }

  if (state.partial) app.partial = `${app.partial ? `${app.partial} ` : ''}${state.partial}`.trim()
  if (unreadable > 0) app.warnings.push(`${unreadable} package file(s) could not be read and are not included in the statistics.`)

  const properties = app.properties
  app.name = asString(properties?.Name) ?? base
  for (const name of connectionNames(parseDoubleEncoded(properties?.LocalConnectionReferences))) connections.add(name)
  for (const source of readDataSources(parseDoubleEncoded(properties?.LocalDatabaseReferences))) {
    if (!dataSources.has(source.name)) dataSources.set(source.name, source)
  }

  app.controls = state.controls
  app.screens = [...screenNames].sort()
  app.dataSources = [...dataSources.values()].sort((a, b) => a.name.localeCompare(b.name))
  app.connections = [...connections].sort()
  return app
}

/** Engine and layout facts straight from `Header.json` and `Properties.json`. */
export function readEngineInfo(app: ParsedCanvasApp): CanvasEngineInfo {
  const header = app.header
  const properties = app.properties
  const info: CanvasEngineInfo = { sources: [] }
  const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : undefined)
  if (header) {
    info.docVersion = text(header.DocVersion)
    info.minVersionToLoad = text(header.MinVersionToLoad)
    info.msappStructureVersion = text(header.MSAppStructureVersion)
    info.lastSavedUtc = text(header.LastSavedDateTimeUTC)
    info.sources.push('Header.json')
  }
  if (properties) {
    info.originatingVersion = text(properties.OriginatingVersion)
    info.sources.push('Properties.json')
  }
  return info
}

const APP_TYPES: Record<string, string> = { '0': 'DesktopOrTablet', '1': 'Phone', '2': 'Web' }

export function readLayoutInfo(app: ParsedCanvasApp): CanvasLayoutInfo {
  const p = app.properties
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
  const bool = (value: unknown) => (typeof value === 'boolean' ? value : undefined)
  const rawType = p?.DocumentAppType
  return {
    appType: rawType === undefined ? undefined : (APP_TYPES[String(rawType)] ?? String(rawType)),
    width: number(p?.DocumentLayoutWidth),
    height: number(p?.DocumentLayoutHeight),
    orientation: asString(p?.DocumentLayoutOrientation),
    scaleToFit: bool(p?.DocumentLayoutScaleToFit),
    lockOrientation: bool(p?.DocumentLayoutLockOrientation),
    maintainAspectRatio: bool(p?.DocumentLayoutMaintainAspectRatio),
    dataRowLimit: number(p?.DefaultConnectedDataSourceMaxGetRowsCount),
  }
}

export function readPreviewFlags(app: ParsedCanvasApp): string[] {
  const raw = app.properties?.AppPreviewFlagsKey
  if (!Array.isArray(raw)) return []
  return raw.filter((flag): flag is string => typeof flag === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(flag)).sort()
}
