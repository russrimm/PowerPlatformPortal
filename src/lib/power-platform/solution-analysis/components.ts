import 'server-only'
import { XMLParser } from 'fast-xml-parser'
import type {
  ComponentInventory,
  EnvironmentVariableSummary,
  SolutionExtraction,
  SolutionManifest,
} from './types'

/**
 * Builds the component census for a solution.
 *
 * The previous inline implementation matched `customizations.xml` with regexes
 * such as `/<Entity[^>]*>\s*<Name>([^<]+)<\/Name>/gi`, which only matched when
 * the child element happened to be first and broke on attribute ordering. This
 * parses the document instead, using the `fast-xml-parser` dependency the
 * project already ships.
 */

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseAttributeValue: false,
  parseTagValue: false,
  // Dataverse mixes casing across export versions (`Entity` vs `entity`).
  transformTagName: (tag) => tag.toLowerCase(),
  transformAttributeName: (attr) => attr.toLowerCase(),
})

type XmlNode = Record<string, unknown>

function safeParseXml(xml: string): XmlNode | null {
  try {
    return parser.parse(xml) as XmlNode
  } catch {
    return null
  }
}

/** Normalizes fast-xml-parser output, which collapses single children. */
function toArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/** Reads a scalar, whether it arrived as a string or a `{ '#text': … }` node. */
function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number') return String(value)
  if (value && typeof value === 'object') {
    const text = (value as XmlNode)['#text']
    if (typeof text === 'string') return text.trim() || undefined
    const attr = (value as XmlNode)['@_default']
    if (typeof attr === 'string') return attr.trim() || undefined
  }
  return undefined
}

/** Depth-first search for the first node under `root` with the given tag. */
function findNode(root: unknown, tag: string, depth = 0): XmlNode | null {
  if (!root || typeof root !== 'object' || depth > 12) return null
  const node = root as XmlNode
  if (node[tag] && typeof node[tag] === 'object') return node[tag] as XmlNode
  for (const value of Object.values(node)) {
    for (const child of toArray(value)) {
      const found = findNode(child, tag, depth + 1)
      if (found) return found
    }
  }
  return null
}

/** Collects every node with the given tag, at any depth. */
function collectNodes(root: unknown, tag: string, depth = 0, out: XmlNode[] = []): XmlNode[] {
  if (!root || typeof root !== 'object' || depth > 12) return out
  const node = root as XmlNode
  for (const [key, value] of Object.entries(node)) {
    if (key === tag) {
      for (const item of toArray(value)) {
        if (item && typeof item === 'object') out.push(item as XmlNode)
      }
    }
    for (const item of toArray(value)) {
      collectNodes(item, tag, depth + 1, out)
    }
  }
  return out
}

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

/** Environment variable `type` value for the Secret data type. */
const SECRET_VARIABLE_TYPE = '100000005'

/** Reads one `environmentvariabledefinition` node. */
function readEnvironmentVariable(definition: XmlNode, fallbackName: string): EnvironmentVariableSummary {
  const secretStore = textOf(definition.secretstore)
  const type = textOf(definition.type) ?? textOf(definition['@_type'])
  const defaultValue = textOf(definition.defaultvalue)

  return {
    schemaName:
      textOf(definition['@_schemaname']) ?? textOf(definition.schemaname) ?? fallbackName,
    // `displayname` is a child element in some exports and a `default`
    // attribute in others; `textOf` handles both shapes.
    displayName: textOf(definition.displayname) ?? '',
    description: textOf(definition.description) ?? '',
    isSecret: secretStore === '1' || type === SECRET_VARIABLE_TYPE,
    isRequired: textOf(definition.isrequired) === '1',
    hasDefaultValue: Boolean(defaultValue),
  }
}

/**
 * Reads environment variable definitions and their secret-store configuration.
 *
 * Definitions live in per-variable files under
 * `environmentvariabledefinitions/` in some exports and inline in
 * `customizations.xml` in others, so both are collected.
 */
function parseEnvironmentVariables(extraction: SolutionExtraction): EnvironmentVariableSummary[] {
  const bySchemaName = new Map<string, EnvironmentVariableSummary>()

  for (const [path, xml] of Object.entries(extraction.xml.contents)) {
    const lower = path.toLowerCase()
    const isDefinitionFile = lower.includes('environmentvariabledefinition')
    if (!isDefinitionFile && !lower.endsWith('customizations.xml')) continue

    const parsed = safeParseXml(xml)
    if (!parsed) continue

    // Path shape is `environmentvariabledefinitions/<schemaname>/…xml`.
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
        // element, and older ones omit it entirely — in which case the presence
        // of a JSON definition (vs. XAML) is the reliable signal.
        const category = textOf(workflow['@_category']) ?? textOf(workflow.category)
        const isCloudFlow =
          category === '5' ||
          (category === undefined &&
            Boolean(workflow.jsonfilename ?? workflow['@_jsonfilename']))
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

      for (const reference of collectNodes(parsed, 'connectionreference')) {
        const name =
          textOf(reference['@_connectionreferencelogicalname']) ??
          textOf(reference.connectionreferencedisplayname) ??
          textOf(reference.connectionreferencelogicalname)
        if (name) inventory.connectionReferences.push(name)
      }
    }
  }

  for (const [path, content] of Object.entries(extraction.json.contents)) {
    const lower = path.toLowerCase()
    const parsed = safeJsonParse(content)
    if (!parsed) continue

    if (lower.includes('/workflows/') || lower.endsWith('definition.json')) {
      const name = displayNameFromJson(parsed)
      if (name) inventory.flows.push(name)
    }

    if (lower.includes('canvasapps') && (lower.endsWith('.json') || lower.endsWith('meta.xml'))) {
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
