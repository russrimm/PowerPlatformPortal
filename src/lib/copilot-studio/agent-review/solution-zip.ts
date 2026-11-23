// Parses an exported Copilot Studio / Power Platform solution ZIP into bots and
// their components.
//
// Ported from the Copilot Agent Kit agent-review-pipeline
// (src/parser/csZipParser.ts). See ./NOTICE.

import 'server-only'
import JSZip from 'jszip'
import type {
  BotComponent,
  CloudFlowDetail,
  SolutionZipBot,
  SolutionZipParseResult,
} from './types'

/** Refuse archives with an implausible number of entries. */
const MAX_ENTRIES = 20_000
/** Total uncompressed bytes we are willing to read out of one archive. */
const MAX_TOTAL_UNCOMPRESSED_BYTES = 256 * 1024 * 1024
/** Largest single entry we will read. */
const MAX_ENTRY_BYTES = 16 * 1024 * 1024

interface SizedZipObject extends JSZip.JSZipObject {
  _data?: { uncompressedSize?: number }
}

/**
 * Tracks how many uncompressed bytes we have pulled out of an archive so a zip
 * bomb cannot exhaust the server process.
 */
class ReadBudget {
  private remaining = MAX_TOTAL_UNCOMPRESSED_BYTES
  /** Entries that were not read, so the caller can say the review is incomplete. */
  skipped = 0

  async read(entry: JSZip.JSZipObject | undefined): Promise<string> {
    if (!entry) return ''

    const declaredSize = (entry as SizedZipObject)._data?.uncompressedSize
    if (typeof declaredSize === 'number') {
      if (declaredSize > MAX_ENTRY_BYTES || declaredSize > this.remaining) {
        this.skipped += 1
        return ''
      }
    }

    let text: string
    try {
      text = await entry.async('string')
    } catch {
      this.skipped += 1
      return ''
    }

    const bytes = Buffer.byteLength(text, 'utf8')
    if (bytes > MAX_ENTRY_BYTES || bytes > this.remaining) {
      this.skipped += 1
      return ''
    }
    this.remaining -= bytes
    return text
  }
}

function matchTag(xml: string, tag: string): string | undefined {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'))
  const value = match?.[1]?.trim()
  return value || undefined
}

/**
 * Component folders are named either exactly after their parent bot's schema
 * name or `<botSchemaName>.<component>`. Longest match wins so that bots whose
 * schema names share a prefix are not confused.
 */
function resolveParentSchemaName(folder: string, knownSchemaNames: string[]): string | null {
  const sorted = [...knownSchemaNames].sort((a, b) => b.length - a.length)
  for (const schemaName of sorted) {
    if (folder === schemaName || folder.startsWith(`${schemaName}.`)) return schemaName
  }
  return null
}

function directChildFolders(zip: JSZip, prefix: string): Set<string> {
  const folders = new Set<string>()
  for (const filePath of Object.keys(zip.files)) {
    if (!filePath.startsWith(prefix)) continue
    const segments = filePath.split('/')
    if (segments.length !== 3) continue
    if (segments[1]) folders.add(segments[1])
  }
  return folders
}

const normalizeGuid = (value: string) => value.replace(/[{}]/g, '').toLowerCase()

/** `/providers/Microsoft.PowerApps/apis/shared_keyvault` -> `shared_keyvault`. */
function connectorNameFromId(connectorId: string): string {
  return connectorId.split('/').filter(Boolean).pop() ?? connectorId
}

/**
 * Map each connection reference logical name in `customizations.xml` to its
 * connector, so a reference can be reported as `shared_keyvault` rather than as
 * an opaque logical name.
 */
async function parseConnectionReferences(
  zip: JSZip,
  budget: ReadBudget,
): Promise<Map<string, string>> {
  const byLogicalName = new Map<string, string>()

  const customizationsXml = await budget.read(zip.files['customizations.xml'])
  if (!customizationsXml) return byLogicalName

  const block = customizationsXml.match(
    /<connectionreferences>([\s\S]*?)<\/connectionreferences>/i,
  )?.[1]
  if (!block) return byLogicalName

  const entryTag = /<connectionreference\b[^>]*>([\s\S]*?)<\/connectionreference>/gi
  for (const match of block.matchAll(entryTag)) {
    const logicalName = match[0].match(
      /connectionreferencelogicalname\s*=\s*"([^"]+)"/i,
    )?.[1]
    const connectorId = matchTag(match[1] ?? '', 'connectorid')
    if (logicalName && connectorId) {
      byLogicalName.set(logicalName, connectorNameFromId(connectorId))
    }
  }

  return byLogicalName
}

/**
 * Connectors used by tool components, from `Assets/botcomponent_connectionreferenceset.xml`.
 * Keyed by the tool's component schema name.
 */
async function parseToolConnectors(
  zip: JSZip,
  budget: ReadBudget,
  connectorsByLogicalName: Map<string, string>,
): Promise<Record<string, string[]>> {
  const byComponent: Record<string, string[]> = {}

  const setXml = await budget.read(zip.files['Assets/botcomponent_connectionreferenceset.xml'])
  if (!setXml) return byComponent

  const linkTag = /<botcomponent_connectionreference\b[^>]*>/gi
  for (const [tag] of setXml.matchAll(linkTag)) {
    const componentSchemaName = tag.match(/botcomponentid\.schemaname\s*=\s*"([^"]+)"/i)?.[1]
    const logicalName = tag.match(
      /connectionreferenceid\.connectionreferencelogicalname\s*=\s*"([^"]+)"/i,
    )?.[1]
    if (!componentSchemaName || !logicalName) continue

    // The logical name is `<bot>.<connector>.<hash>`; fall back to that middle
    // segment when customizations.xml did not declare the reference.
    const connector =
      connectorsByLogicalName.get(logicalName) ??
      logicalName.split('.').find((segment) => segment.startsWith('shared_')) ??
      logicalName

    byComponent[componentSchemaName] ??= []
    if (!byComponent[componentSchemaName].includes(connector)) {
      byComponent[componentSchemaName].push(connector)
    }
  }

  return byComponent
}

/**
 * Connectors each cloud flow depends on, read from the flow definitions under
 * `Workflows/`. The GUID in the file name is the workflow id.
 */
async function parseWorkflowConnectors(
  zip: JSZip,
  budget: ReadBudget,
  connectorsByLogicalName: Map<string, string>,
): Promise<Map<string, string[]>> {
  const byWorkflowId = new Map<string, string[]>()

  for (const filePath of Object.keys(zip.files)) {
    if (!/^Workflows\/.+\.json$/i.test(filePath)) continue

    const guid = filePath.match(
      /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i,
    )?.[1]
    if (!guid) continue

    const text = await budget.read(zip.files[filePath])
    if (!text) continue

    let references: Record<string, unknown> | undefined
    try {
      const definition = JSON.parse(text) as Record<string, unknown>
      const properties = definition.properties as Record<string, unknown> | undefined
      references = properties?.connectionReferences as Record<string, unknown> | undefined
    } catch {
      continue
    }
    if (!references) continue

    const connectors: string[] = []
    for (const [key, raw] of Object.entries(references)) {
      const reference = raw as Record<string, unknown> | undefined
      const api = reference?.api as Record<string, unknown> | undefined
      const connection = reference?.connection as Record<string, unknown> | undefined
      const logicalName = connection?.connectionReferenceLogicalName as string | undefined

      const connector =
        (api?.name as string | undefined) ??
        (logicalName ? connectorsByLogicalName.get(logicalName) : undefined) ??
        logicalName?.split('.').find((segment) => segment.startsWith('shared_')) ??
        key
      if (!connectors.includes(connector)) connectors.push(connector)
    }

    byWorkflowId.set(normalizeGuid(guid), connectors)
  }

  return byWorkflowId
}

/**
 * Build the topic-to-cloud-flow map from `Assets/botcomponent_workflowset.xml`,
 * naming each flow from `customizations.xml`.
 *
 * A flow invoked inline from a topic (`kind: InvokeFlowAction`) is not exported
 * as a tool component, so it is invisible to the component walk. Admins
 * reviewing an agent still need to know it calls those flows.
 */
async function parseCloudFlows(
  zip: JSZip,
  budget: ReadBudget,
  knownSchemaNames: string[],
  singleBotFallback: string | null,
  connectorsByWorkflowId: Map<string, string[]>,
): Promise<Record<string, CloudFlowDetail[]>> {
  const byBot: Record<string, CloudFlowDetail[]> = {}

  const workflowSetXml = await budget.read(zip.files['Assets/botcomponent_workflowset.xml'])
  if (!workflowSetXml) return byBot

  const namesById = new Map<string, string>()
  const customizationsXml = await budget.read(zip.files['customizations.xml'])
  if (customizationsXml) {
    const workflowTag = /<Workflow\b[^>]*>/gi
    for (const [tag] of customizationsXml.matchAll(workflowTag)) {
      const id = tag.match(/WorkflowId\s*=\s*"([^"]+)"/i)?.[1]
      const name = tag.match(/\bName\s*=\s*"([^"]+)"/i)?.[1]
      if (id && name) namesById.set(normalizeGuid(id), name)
    }
  }

  const linkTag = /<botcomponent_workflow\b[^>]*>/gi
  for (const [tag] of workflowSetXml.matchAll(linkTag)) {
    const componentSchemaName = tag.match(/botcomponentid\.schemaname\s*=\s*"([^"]+)"/i)?.[1]
    const rawWorkflowId = tag.match(/workflowid\.workflowid\s*=\s*"([^"]+)"/i)?.[1]
    if (!componentSchemaName || !rawWorkflowId) continue

    const parentSchemaName =
      resolveParentSchemaName(componentSchemaName, knownSchemaNames) ?? singleBotFallback
    if (!parentSchemaName) continue

    const workflowId = normalizeGuid(rawWorkflowId)
    // The component schema name is `<bot>.topic.<TopicName>`; the last segment
    // is the closest thing to a readable topic name available here.
    const topicName = componentSchemaName.split('.').pop() ?? componentSchemaName

    byBot[parentSchemaName] ??= []
    const existing = byBot[parentSchemaName].find((flow) => flow.workflowId === workflowId)
    if (existing) {
      if (!existing.invokedByTopics.includes(topicName)) existing.invokedByTopics.push(topicName)
      continue
    }

    byBot[parentSchemaName].push({
      name: namesById.get(workflowId) ?? workflowId,
      workflowId,
      invokedByTopics: [topicName],
      connectors: connectorsByWorkflowId.get(workflowId) ?? [],
    })
  }

  return byBot
}

/** Parse a Copilot Studio solution ZIP buffer into bot and component data. */
export async function parseSolutionZip(buffer: Buffer): Promise<SolutionZipParseResult> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    throw new Error('Could not read the file. Make sure it is a valid .zip archive.')
  }

  const entryCount = Object.keys(zip.files).length
  if (entryCount > MAX_ENTRIES) {
    throw new Error(`Archive has ${entryCount} entries, which exceeds the ${MAX_ENTRIES} entry limit.`)
  }

  if (!zip.files['[Content_Types].xml'] && !zip.files['solution.xml']) {
    throw new Error(
      'This does not look like a Power Platform solution export: no [Content_Types].xml or solution.xml at the archive root.',
    )
  }

  const budget = new ReadBudget()
  const bots: SolutionZipBot[] = []
  const componentsBySchemaName: Record<string, BotComponent[]> = {}

  const botSchemaNames = directChildFolders(zip, 'bots/')

  for (const schemaName of botSchemaNames) {
    const botXml = await budget.read(zip.files[`bots/${schemaName}/bot.xml`])
    if (!botXml) continue

    let generativeActionsEnabled = false
    const configText = await budget.read(zip.files[`bots/${schemaName}/configuration.json`])
    if (configText) {
      try {
        const config = JSON.parse(configText) as Record<string, unknown>
        const settings = config.settings as Record<string, unknown> | undefined
        generativeActionsEnabled = settings?.GenerativeActionsEnabled === true
      } catch {
        generativeActionsEnabled = false
      }
    }

    bots.push({
      schemaName,
      name: matchTag(botXml, 'name') ?? schemaName,
      generativeActionsEnabled,
      description: matchTag(botXml, 'description'),
    })
    componentsBySchemaName[schemaName] = []
  }

  const knownSchemaNames = Array.from(botSchemaNames)
  const singleBotFallback = knownSchemaNames.length === 1 ? knownSchemaNames[0] : null

  for (const folder of directChildFolders(zip, 'botcomponents/')) {
    const parentSchemaName = resolveParentSchemaName(folder, knownSchemaNames) ?? singleBotFallback
    if (!parentSchemaName) continue

    const componentXml = await budget.read(zip.files[`botcomponents/${folder}/botcomponent.xml`])
    if (!componentXml) continue

    // statecode 1 means the component is deactivated; upstream skips those.
    if ((matchTag(componentXml, 'statecode') ?? '0') !== '0') continue

    const content = await budget.read(zip.files[`botcomponents/${folder}/data`])

    componentsBySchemaName[parentSchemaName] ??= []
    componentsBySchemaName[parentSchemaName].push({
      botcomponentid: `zip-${parentSchemaName}-${folder}`,
      botid: parentSchemaName,
      componenttype: matchTag(componentXml, 'componenttype') ?? '0',
      content,
      name: matchTag(componentXml, 'name') ?? folder,
      componentidunique: `zip-${folder}`,
      schemaname: folder,
      description: matchTag(componentXml, 'description'),
    })
  }

  const connectorsByLogicalName = await parseConnectionReferences(zip, budget)
  const connectorsByWorkflowId = await parseWorkflowConnectors(zip, budget, connectorsByLogicalName)
  const toolConnectorsBySchemaName = await parseToolConnectors(zip, budget, connectorsByLogicalName)

  const cloudFlowsBySchemaName = await parseCloudFlows(
    zip,
    budget,
    knownSchemaNames,
    singleBotFallback,
    connectorsByWorkflowId,
  )

  return {
    bots,
    componentsBySchemaName,
    cloudFlowsBySchemaName,
    toolConnectorsBySchemaName,
    unreadableEntryCount: budget.skipped,
  }
}
