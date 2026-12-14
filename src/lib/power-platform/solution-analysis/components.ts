import 'server-only'
import { isSecretLiteral, SECRET_MARKER } from './redact'
import { collectNodes, findNode, safeParseXml, textOf, type XmlNode } from './xml'
import type {
  CanvasEngineInfo,
  ComponentInventory,
  ConnectionReferenceSummary,
  DependencyEntry,
  EnvironmentVariableSummary,
  SolutionExtraction,
  SolutionManifest,
} from './types'

/**
 * Builds the component census for a solution.
 *
 * `customizations.xml` is parsed as a document rather than matched with
 * regular expressions, using the `fast-xml-parser` dependency the project
 * already ships (see `xml.ts` for the hostile-XML rules).
 */

/** Reads solution identity from `solution.xml`. */
export function parseManifest(extraction: SolutionExtraction): SolutionManifest {
  const entry = Object.entries(extraction.xml.contents).find(([path]) =>
    path.toLowerCase().endsWith('solution.xml'),
  )
  if (!entry) return {}

  const parsed = safeParseXml(entry[1])
  if (!parsed) return {}

  const manifest = findNode(parsed, 'solutionmanifest')
  if (!manifest) return {}

  const publisher = findNode(manifest, 'publisher')
  const managedRaw = textOf(manifest.managed)

  return {
    uniqueName: textOf(manifest.uniquename),
    displayName:
      textOf(findNode(manifest, 'localizedname')?.['@_description']) ??
      textOf(findNode(manifest, 'localizedname')) ??
      textOf(manifest.uniquename),
    version: textOf(manifest.version),
    publisher:
      textOf(findNode(publisher ?? {}, 'localizedname')?.['@_description']) ??
      textOf(publisher?.uniquename),
    publisherPrefix: textOf(publisher?.customizationprefix),
    managed: managedRaw === undefined ? undefined : managedRaw === '1' || managedRaw === 'true',
  }
}

/** Dependencies that `solution.xml` records as missing (`MissingDependencies`). */
export function parseMissingDependencies(extraction: SolutionExtraction): DependencyEntry[] {
  const entry = Object.entries(extraction.xml.contents).find(([path]) =>
    path.toLowerCase().endsWith('solution.xml'),
  )
  const parsed = entry ? safeParseXml(entry[1]) : null
  if (!parsed) return []

  const entries: DependencyEntry[] = []
  for (const dependency of collectNodes(parsed, 'missingdependency')) {
    const required = findNode(dependency, 'required')
    const dependent = findNode(dependency, 'dependent')
    const requiredName = textOf(required?.['@_displayname']) ?? textOf(required?.['@_key'])
    if (!requiredName) continue
    const solution = textOf(required?.['@_solution'])
    entries.push({
      requiredComponent: solution ? `${requiredName} (solution ${solution})` : requiredName,
      requiredType: textOf(required?.['@_type']),
      dependentComponent: textOf(dependent?.['@_displayname']) ?? textOf(dependent?.['@_key']),
      dependentType: textOf(dependent?.['@_type']),
    })
  }
  return entries.slice(0, 500)
}

/** Environment variable `type` values documented for `environmentvariabledefinition`. */
export const ENVIRONMENT_VARIABLE_TYPES: Readonly<Record<string, string>> = {
  '100000000': 'Text',
  '100000001': 'Number',
  '100000002': 'Yes/No',
  '100000003': 'JSON',
  '100000004': 'Data source',
  '100000005': 'Secret',
}

const SECRET_VARIABLE_TYPE = '100000005'

/** Reads one `environmentvariabledefinition` node. Secret defaults are never copied. */
function readEnvironmentVariable(definition: XmlNode, fallbackName: string): EnvironmentVariableSummary {
  const type = textOf(definition.type) ?? textOf(definition['@_type'])
  const isSecret = type === SECRET_VARIABLE_TYPE
  const rawDefault = textOf(definition.defaultvalue)
  const summary: EnvironmentVariableSummary = {
    schemaName: textOf(definition['@_schemaname']) ?? textOf(definition.schemaname) ?? fallbackName,
    // `displayname` is a child element in some exports and a `default` attribute in others.
    displayName: textOf(definition.displayname) ?? '',
    description: textOf(definition.description) ?? '',
    isSecret,
    isRequired: textOf(definition.isrequired) === '1',
    hasDefaultValue: Boolean(rawDefault),
    type: type ? (ENVIRONMENT_VARIABLE_TYPES[type] ?? `Type ${type}`) : undefined,
    typeCode: type && /^\d+$/.test(type) ? Number(type) : undefined,
    sources: ['package'],
  }
  if (!isSecret && rawDefault) {
    summary.defaultValue = isSecretLiteral(rawDefault, summary.schemaName) ? SECRET_MARKER : rawDefault.slice(0, 500)
  }
  return summary
}

/**
 * Reads environment variable definitions.
 *
 * Definitions live in per-variable files under `environmentvariabledefinitions/`
 * in some exports and inline in `customizations.xml` in others, so both are
 * collected. Values files are never read.
 */
export function parseEnvironmentVariables(extraction: SolutionExtraction): EnvironmentVariableSummary[] {
  const bySchemaName = new Map<string, EnvironmentVariableSummary>()

  for (const [path, xml] of Object.entries(extraction.xml.contents)) {
    const lower = path.toLowerCase()
    const isDefinitionFile = lower.includes('environmentvariabledefinition')
    if (!isDefinitionFile && !lower.endsWith('customizations.xml')) continue

    const parsed = safeParseXml(xml)
    if (!parsed) continue

    // Path shape is `environmentvariabledefinitions/<schemaname>/...xml`.
    const fallbackName = path.split('/').slice(-2)[0] ?? path

    for (const definition of collectNodes(parsed, 'environmentvariabledefinition')) {
      const variable = readEnvironmentVariable(definition, fallbackName)
      if (!variable.schemaName) continue
      // A dedicated definition file is more complete than the inline copy.
      const existing = bySchemaName.get(variable.schemaName)
      if (!existing || isDefinitionFile) bySchemaName.set(variable.schemaName, variable)
    }
  }

  return [...bySchemaName.values()].sort((a, b) => a.schemaName.localeCompare(b.schemaName))
}

/** Connection references declared in `customizations.xml`. */
export function parseConnectionReferences(extraction: SolutionExtraction): ConnectionReferenceSummary[] {
  const customizations = Object.entries(extraction.xml.contents).find(([path]) =>
    path.toLowerCase().endsWith('customizations.xml'),
  )
  const parsed = customizations ? safeParseXml(customizations[1]) : null
  if (!parsed) return []

  const references = new Map<string, ConnectionReferenceSummary>()
  for (const reference of collectNodes(parsed, 'connectionreference')) {
    const logicalName =
      textOf(reference['@_connectionreferencelogicalname']) ?? textOf(reference.connectionreferencelogicalname)
    if (!logicalName) continue
    const connectorId = textOf(reference.connectorid)
    const segment = connectorId?.split('/').filter(Boolean).pop()
    const state = textOf(reference.statecode)
    references.set(logicalName, {
      logicalName,
      displayName: textOf(reference.connectionreferencedisplayname),
      connector: segment ? segment.replace(/^shared_/i, '') : undefined,
      connectorKind: 'unknown',
      active: state === undefined ? undefined : state === '0',
      usedBy: [],
      sources: ['package'],
    })
  }
  return [...references.values()].sort((a, b) => a.logicalName.localeCompare(b.logicalName))
}

export interface CanvasAppMeta {
  /** Base name used to match the `.msapp` file. */
  key: string
  name: string
  displayName?: string
  status?: string
  engine: CanvasEngineInfo
}

function appKey(path: string): string {
  const file = (path.split('/').pop() ?? path).replace(/\.(meta\.)?xml$/i, '').replace(/\.msapp$/i, '')
  return file.replace(/_DocumentUri$/i, '').toLowerCase()
}

/** Canvas App metadata XML shipped next to each `.msapp` in the solution package. */
export function parseCanvasAppMetadata(extraction: SolutionExtraction): Map<string, CanvasAppMeta> {
  const result = new Map<string, CanvasAppMeta>()
  for (const [path, xml] of Object.entries(extraction.xml.contents)) {
    if (!path.toLowerCase().includes('canvasapps/')) continue
    const parsed = safeParseXml(xml)
    const app = parsed ? findNode(parsed, 'canvasapp') : null
    if (!app) continue
    const name = textOf(app.name) ?? appKey(path)
    const engine: CanvasEngineInfo = {
      createdByClientVersion: textOf(app.createdbyclientversion),
      minClientVersion: textOf(app.minclientversion),
      appVersion: textOf(app.appversion),
      sources: ['solution package canvas app metadata'],
    }
    result.set(appKey(path), { key: appKey(path), name, displayName: textOf(app.displayname), status: textOf(app.status), engine })
  }
  return result
}

export function canvasAppKey(msappPath: string): string {
  return appKey(msappPath)
}

export interface WorkflowMeta {
  name: string
  jsonFileName?: string
  category?: string
  stateCode?: string
}

/** Workflow rows from `customizations.xml` (cloud flows have a JSON definition file). */
export function parseWorkflowMetadata(extraction: SolutionExtraction): WorkflowMeta[] {
  const customizations = Object.entries(extraction.xml.contents).find(([path]) =>
    path.toLowerCase().endsWith('customizations.xml'),
  )
  const parsed = customizations ? safeParseXml(customizations[1]) : null
  if (!parsed) return []
  const result: WorkflowMeta[] = []
  for (const workflow of collectNodes(parsed, 'workflow')) {
    const name = textOf(workflow['@_name']) ?? textOf(workflow.name)
    if (!name) continue
    result.push({
      name,
      jsonFileName: textOf(workflow.jsonfilename) ?? textOf(workflow['@_jsonfilename']),
      category: textOf(workflow['@_category']) ?? textOf(workflow.category),
      stateCode: textOf(workflow.statecode) ?? textOf(workflow['@_statecode']),
    })
  }
  return result
}

function displayNameFromJson(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const properties = record.properties as Record<string, unknown> | undefined
  const candidates = [
    properties?.displayName,
    record.displayName,
    record.DisplayName,
    record.name,
    record.Name,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return undefined
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Builds the full component inventory.
 *
 * @param extraction Result of {@link import('./extract').extractSolution}.
 */
export function buildInventory(extraction: SolutionExtraction): ComponentInventory {
  const inventory: ComponentInventory = {
    entities: [],
    forms: 0,
    views: 0,
    flows: [],
    classicWorkflows: [],
    canvasApps: [],
    modelDrivenApps: [],
    connectionReferences: [],
    customConnectors: [],
    webResources: [],
    pluginAssemblies: [],
    securityRoles: [],
    environmentVariables: parseEnvironmentVariables(extraction),
  }

  const customizations = Object.entries(extraction.xml.contents).find(([path]) =>
    path.toLowerCase().endsWith('customizations.xml'),
  )

  if (customizations) {
    const parsed = safeParseXml(customizations[1])
    if (parsed) {
      for (const entity of collectNodes(findNode(parsed, 'entities') ?? parsed, 'entity')) {
        const name = textOf(entity.name) ?? textOf((entity.name as XmlNode)?.['@_localizedname'])
        if (name) inventory.entities.push(name)
      }

      inventory.forms = collectNodes(parsed, 'systemform').length
      inventory.views = collectNodes(parsed, 'savedquery').length

      for (const role of collectNodes(parsed, 'role')) {
        const name = textOf(role['@_name']) ?? textOf(role.name)
        if (name) inventory.securityRoles.push(name)
      }

      for (const workflow of collectNodes(parsed, 'workflow')) {
        const name = textOf(workflow['@_name']) ?? textOf(workflow.name)
        if (!name) continue
        // Category 5 is a modern cloud flow; anything else is a classic
        // process. Exports vary on whether Category is an attribute or a child
        // element, and older ones omit it entirely, in which case the presence
        // of a JSON definition (vs. XAML) is the reliable signal.
        const category = textOf(workflow['@_category']) ?? textOf(workflow.category)
        const isCloudFlow =
          category === '5' ||
          (category === undefined && Boolean(workflow.jsonfilename ?? workflow['@_jsonfilename']))
        if (isCloudFlow) inventory.flows.push(name)
        else inventory.classicWorkflows.push(name)
      }

      for (const app of collectNodes(parsed, 'appmodule')) {
        const name =
          textOf(findNode(app, 'localizedname')?.['@_description']) ??
          textOf(app.uniquename) ??
          textOf(app.name)
        if (name) inventory.modelDrivenApps.push(name)
      }
    }
  }

  inventory.connectionReferences = parseConnectionReferences(extraction).map((reference) => reference.logicalName)

  for (const [path, content] of Object.entries(extraction.json.contents)) {
    const lower = path.toLowerCase()
    const parsed = safeJsonParse(content)
    if (!parsed) continue

    if (lower.includes('/workflows/') || lower.endsWith('definition.json')) {
      const name = displayNameFromJson(parsed)
      if (name) inventory.flows.push(name)
    }

    if (lower.includes('canvasapps') && lower.endsWith('.json')) {
      const name = displayNameFromJson(parsed)
      if (name) inventory.canvasApps.push(name)
    }

    if (lower.includes('connector') && !lower.includes('connectionreference')) {
      const name = displayNameFromJson(parsed)
      if (name) inventory.customConnectors.push(name)
    }
  }

  // Canvas Apps are also discoverable from the archives themselves, which is
  // authoritative when the metadata JSON is missing.
  for (const archivePath of Object.keys(extraction.canvasArchives)) {
    const name = (archivePath.split('/').pop() ?? archivePath).replace(/\.msapp$/i, '')
    inventory.canvasApps.push(name)
  }

  for (const file of extraction.files) {
    if (['js', 'css', 'html', 'htm'].includes(file.extension) && !file.container) {
      inventory.webResources.push(file.path)
    }
    if (file.extension === 'dll') {
      inventory.pluginAssemblies.push(file.path)
    }
  }

  const dedupe = (values: string[]) => [...new Set(values)].sort()
  inventory.entities = dedupe(inventory.entities)
  inventory.flows = dedupe(inventory.flows)
  inventory.classicWorkflows = dedupe(inventory.classicWorkflows)
  inventory.canvasApps = dedupe(inventory.canvasApps)
  inventory.modelDrivenApps = dedupe(inventory.modelDrivenApps)
  inventory.connectionReferences = dedupe(inventory.connectionReferences)
  inventory.customConnectors = dedupe(inventory.customConnectors)
  inventory.securityRoles = dedupe(inventory.securityRoles)
  inventory.webResources = dedupe(inventory.webResources)
  inventory.pluginAssemblies = dedupe(inventory.pluginAssemblies)

  return inventory
}
