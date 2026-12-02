import type {
  CellValue,
  LineageEdge,
  LineageNode,
  SearchResultRow,
  SectionColumn,
  SectionRow,
} from './types'
import { LINEAGE_LIMITS } from './types'
import { cleanText, isGuid, isPowerPlatformRelatedType, POWER_PLATFORM_SOURCE_KINDS } from './validation'

/**
 * Pure parsers from Purview response bodies to display rows. Every field is
 * optional and validated, because several APIs are preview versions and bodies
 * differ across account kinds; an unexpected shape yields fewer rows or empty
 * cells, never an exception. Free text is cleaned and truncated before it can
 * reach the browser, and contact/principal identifiers are never copied.
 */

type Rec = Record<string, unknown>

export function rec(value: unknown): Rec | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown, max = 200): string | null {
  return cleanText(value, max)
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** ISO strings and epoch milliseconds (Atlas) become ISO timestamps; anything else is null. */
export function when(value: unknown): string | null {
  let ms: number
  if (typeof value === 'number' && value > 1e11) ms = value
  else if (typeof value === 'string' && value) ms = Date.parse(value)
  else return null
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

function strings(value: unknown, max = 100, limit = 25): string[] {
  return list(value)
    .map((entry) => (typeof entry === 'string' ? text(entry, max) : text(rec(entry)?.name ?? rec(entry)?.displayText, max)))
    .filter((entry): entry is string => Boolean(entry))
    .slice(0, limit)
}

function row(id: string, fields: Record<string, CellValue>): SectionRow {
  return { id, ...fields }
}

function owners(contacts: unknown): number {
  return list(rec(contacts)?.owner).length
}

// ── Account data plane ──────────────────────────────────────────────────────

export const COLLECTION_COLUMNS: SectionColumn[] = [
  { key: 'path', label: 'Collection path', primary: true },
  { key: 'friendlyName', label: 'Name' },
  { key: 'name', label: 'Reference name' },
  { key: 'description', label: 'Description' },
  { key: 'state', label: 'State' },
  { key: 'createdAt', label: 'Created', type: 'date' },
]

export function collectionRows(items: unknown[]): SectionRow[] {
  const byName = new Map<string, Rec>()
  for (const item of items) {
    const entry = rec(item)
    const name = typeof entry?.name === 'string' ? entry.name : null
    if (entry && name) byName.set(name, entry)
  }
  const label = (entry: Rec, name: string) => text(entry.friendlyName, 80) ?? name
  const pathOf = (name: string): string => {
    const parts: string[] = []
    const seen = new Set<string>()
    let current: string | null = name
    while (current && !seen.has(current) && parts.length < 20) {
      seen.add(current)
      const entry = byName.get(current)
      if (!entry) break
      parts.unshift(label(entry, current))
      const parent = rec(entry.parentCollection)?.referenceName
      current = typeof parent === 'string' ? parent : null
    }
    return parts.join(' / ')
  }
  return [...byName.entries()]
    .map(([name, entry]) =>
      row(name, {
        path: pathOf(name),
        friendlyName: label(entry, name),
        name: text(name, 80),
        description: text(entry.description),
        state: text(entry.collectionProvisioningState, 40),
        createdAt: when(rec(entry.systemData)?.createdAt),
      }),
    )
    .sort((a, b) => String(a.path).localeCompare(String(b.path)))
}

// ── Scanning data plane ─────────────────────────────────────────────────────

export const DATA_SOURCE_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Data source', primary: true },
  { key: 'kind', label: 'Kind' },
  { key: 'powerPlatform', label: 'Power Platform family' },
  { key: 'collection', label: 'Collection' },
  { key: 'creationType', label: 'Created' },
]

export interface ParsedDataSource {
  name: string
  kind: string | null
  collection: string | null
  creationType: string | null
}

export function parseDataSources(body: unknown): ParsedDataSource[] {
  return list(rec(body)?.value).flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 120)
    if (!entry || !name) return []
    const properties = rec(entry.properties)
    return [{
      name,
      kind: text(entry.kind, 60),
      collection: text(rec(properties?.collection)?.referenceName, 80),
      creationType: text(entry.creationType ?? properties?.creationType, 40),
    }]
  })
}

export function dataSourceRows(sources: ParsedDataSource[]): SectionRow[] {
  return sources.map((source) =>
    row(source.name, {
      name: source.name,
      kind: source.kind,
      powerPlatform: (source.kind && POWER_PLATFORM_SOURCE_KINDS[source.kind]) || null,
      collection: source.collection,
      creationType: source.creationType,
    }),
  )
}

export const SCAN_COLUMNS: SectionColumn[] = [
  { key: 'scan', label: 'Scan', primary: true },
  { key: 'dataSource', label: 'Data source' },
  { key: 'status', label: 'Last run status' },
  { key: 'runType', label: 'Run type' },
  { key: 'scanLevel', label: 'Scan level' },
  { key: 'ruleset', label: 'Scan ruleset' },
  { key: 'startedAt', label: 'Started', type: 'date' },
  { key: 'endedAt', label: 'Ended', type: 'date' },
  { key: 'error', label: 'Error' },
]

export function scanRows(dataSource: string, body: unknown): SectionRow[] {
  return list(rec(body)?.value).flatMap((item, index) => {
    const scan = rec(item)
    const name = text(scan?.name, 120)
    if (!scan || !name) return []
    const properties = rec(scan.properties)
    const last = rec(scan.lastRunResult) ?? rec(properties?.lastRunResult)
    const error = rec(last?.error)
    return [row(`${dataSource}/${name}/${index}`, {
      scan: name,
      dataSource,
      status: text(last?.status, 40) ?? (last ? null : 'Never run'),
      runType: text(last?.runType, 40),
      scanLevel: text(last?.scanLevelType, 40),
      ruleset: text(properties?.scanRulesetName ?? scan.scanRulesetName, 100),
      startedAt: when(last?.startTime),
      endedAt: when(last?.endTime),
      error: text(error?.code, 80) ?? text(last?.errorMessage, 160),
    })]
  })
}

export const SCANNING_COLUMNS: SectionColumn[] = [
  { key: 'type', label: 'Type' },
  { key: 'name', label: 'Name', primary: true },
  { key: 'detail', label: 'Detail' },
]

export type ScanningKind = 'ruleset' | 'classificationRule' | 'integrationRuntime' | 'keyVault' | 'credential'

const SCANNING_TYPE_LABEL: Record<ScanningKind, string> = {
  ruleset: 'Scan ruleset',
  classificationRule: 'Custom classification rule',
  integrationRuntime: 'Integration runtime',
  keyVault: 'Key Vault connection',
  credential: 'Credential',
}

/** Names and kinds only: credential and key vault properties can reference secrets, so they are never copied. */
export function scanningRows(kind: ScanningKind, body: unknown): { rows: SectionRow[]; systemCount: number } {
  let systemCount = 0
  const rows = list(rec(body)?.value).flatMap((item, index) => {
    const entry = rec(item)
    const name = text(entry?.name, 120)
    if (!entry || !name) return []
    const properties = rec(entry.properties)
    let detail: string | null = null
    if (kind === 'classificationRule') {
      if (/^system$/i.test(String(entry.kind))) {
        systemCount += 1
        return []
      }
    } else if (kind === 'ruleset') {
      detail = [text(entry.kind, 60), text(properties?.scanRulesetType, 20)].filter(Boolean).join(' · ') || null
    } else if (kind === 'integrationRuntime') {
      detail = text(entry.kind, 40)
    } else if (kind === 'credential') {
      detail = text(properties?.type ?? entry.kind, 60)
    }
    return [row(`${kind}/${name}/${index}`, { type: SCANNING_TYPE_LABEL[kind], name, detail })]
  })
  return { rows, systemCount }
}

// ── Data Map data plane ─────────────────────────────────────────────────────

export const ASSET_FACET_COLUMNS: SectionColumn[] = [
  { key: 'facet', label: 'Grouped by' },
  { key: 'value', label: 'Value', primary: true },
  { key: 'count', label: 'Assets', type: 'number' },
  { key: 'powerPlatform', label: 'Power Platform family' },
]

export const ASSET_FACETS = [
  ['assetType', 'Asset type'],
  ['entityType', 'Entity type'],
  ['classification', 'Classification'],
  ['label', 'Label'],
  ['term', 'Glossary term'],
] as const

export function assetFacetRows(body: unknown): SectionRow[] {
  const facets = rec(rec(body)?.['@search.facets'])
  return ASSET_FACETS.flatMap(([key, label]) =>
    list(facets?.[key]).flatMap((item) => {
      const entry = rec(item)
      const value = text(entry?.value, 160)
      const count = num(entry?.count)
      if (!value || count === null) return []
      const related = (key === 'assetType' || key === 'entityType') && isPowerPlatformRelatedType(value)
      return [row(`${key}:${value}`, { facet: label, value, count, powerPlatform: related ? 'Yes' : null })]
    }),
  )
}

export function searchTotal(body: unknown): { total: number | null; approximate: boolean } {
  const fields = rec(body)
  return { total: num(fields?.['@search.count']), approximate: fields?.['@search.count.approximate'] === true }
}

export function searchResultRows(body: unknown): SearchResultRow[] {
  return list(rec(body)?.value).flatMap((item) => {
    const entry = rec(item)
    const guid = entry?.id
    if (!entry || !isGuid(guid)) return []
    const assetTypes = strings(entry.assetType, 60, 5)
    const entityType = text(entry.entityType, 100)
    return [{
      guid,
      name: text(entry.name, 160) ?? text(entry.qualifiedName, 160) ?? guid,
      entityType,
      assetType: assetTypes[0] ?? null,
      qualifiedName: text(entry.qualifiedName, 300),
      description: text(entry.description ?? entry.longDescription, 240),
      classifications: strings(entry.classification, 100, 12),
      terms: strings(entry.term, 100, 12),
      owner: text(entry.owner, 100),
      collectionId: text(entry.collectionId, 80),
      updated: when(entry.updateTime) ?? when(entry.createTime),
      powerPlatformRelated: isPowerPlatformRelatedType(entityType) || assetTypes.some(isPowerPlatformRelatedType),
    }]
  })
}

export const TYPEDEF_COLUMNS: SectionColumn[] = [
  { key: 'group', label: 'Group' },
  { key: 'name', label: 'Name', primary: true },
  { key: 'count', label: 'Count', type: 'number' },
]

const MAX_TYPEDEF_LIST = 200

export function typedefRows(body: unknown): { rows: SectionRow[]; total: number; custom: number; powerPlatform: number } {
  const headers = list(body).flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    const category = text(entry?.category, 40)
    return entry && name && category ? [{ name, category }] : []
  })
  const byCategory = new Map<string, number>()
  for (const header of headers) byCategory.set(header.category, (byCategory.get(header.category) ?? 0) + 1)
  const custom = headers.filter((h) => h.category === 'CLASSIFICATION' && !/^microsoft\./i.test(h.name))
  const powerPlatform = headers.filter((h) => h.category === 'ENTITY' && isPowerPlatformRelatedType(h.name))

  const rows: SectionRow[] = [
    ...[...byCategory.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([category, count]) => row(`category:${category}`, { group: 'Definitions by category', name: category, count })),
    ...custom.slice(0, MAX_TYPEDEF_LIST).map((h) => row(`custom:${h.name}`, { group: 'Custom classification', name: h.name, count: null })),
    ...powerPlatform.slice(0, MAX_TYPEDEF_LIST).map((h) => row(`pp:${h.name}`, { group: 'Dataverse, Power BI, and Fabric entity type', name: h.name, count: null })),
  ]
  return { rows, total: headers.length, custom: custom.length, powerPlatform: powerPlatform.length }
}

export const GLOSSARY_COLUMNS: SectionColumn[] = [
  { key: 'term', label: 'Term', primary: true },
  { key: 'glossary', label: 'Glossary' },
  { key: 'status', label: 'Status' },
  { key: 'abbreviation', label: 'Abbreviation' },
  { key: 'definition', label: 'Definition' },
  { key: 'updatedAt', label: 'Updated', type: 'date' },
]

export interface ParsedGlossary {
  guid: string
  name: string
}

export function parseGlossaries(body: unknown): ParsedGlossary[] {
  return list(body).flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 120)
    return entry && name && isGuid(entry.guid) ? [{ guid: entry.guid, name }] : []
  })
}

export function glossaryTermRows(glossary: string, body: unknown): SectionRow[] {
  return list(body).flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name || !isGuid(entry.guid)) return []
    return [row(entry.guid, {
      term: name,
      glossary,
      status: text(entry.status, 40),
      abbreviation: text(entry.abbreviation, 40),
      definition: text(entry.shortDescription ?? entry.longDescription, 240),
      updatedAt: when(entry.updateTime),
    })]
  })
}

// ── Metadata policy, DevOps, workflow, share ────────────────────────────────

export const POLICY_COLUMNS: SectionColumn[] = [
  { key: 'collection', label: 'Collection', primary: true },
  { key: 'role', label: 'Role' },
  { key: 'principals', label: 'Assigned principals', type: 'number' },
  { key: 'entraRoles', label: 'Through Entra roles', type: 'number' },
]

const ROLE_PREFIX = 'purviewmetadatarole_builtin_'
const ROLE_NAMES: Record<string, string> = {
  'collection-administrator': 'Collection admin',
  'purview-reader': 'Data reader',
  'data-curator': 'Data curator',
  'data-source-administrator': 'Data source admin',
  'policy-author': 'Policy author',
  'workflow-administrator': 'Workflow admin',
}

function roleLabel(ruleId: string): string | null {
  if (!ruleId.startsWith(ROLE_PREFIX)) return null
  const slug = ruleId.slice(ROLE_PREFIX.length).split(':')[0]
  if (!slug) return null
  return ROLE_NAMES[slug] ?? slug.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

/** Counts principals per role per collection. Principal identifiers are counted and discarded. */
export function policyRows(body: unknown): SectionRow[] {
  return list(rec(body)?.values).flatMap((item, policyIndex) => {
    const policy = rec(item)
    const properties = rec(policy?.properties)
    const collection = text(rec(properties?.collection)?.referenceName, 100) ?? text(policy?.name, 100) ?? `policy ${policyIndex + 1}`
    return list(properties?.attributeRules).flatMap((ruleItem, ruleIndex) => {
      const rule = rec(ruleItem)
      const label = typeof rule?.id === 'string' ? roleLabel(rule.id) : null
      if (!rule || !label) return []
      let principals = 0
      let entraRoles = 0
      for (const clause of list(rule.dnfCondition)) {
        for (const atomItem of list(clause)) {
          const atom = rec(atomItem)
          const name = typeof atom?.attributeName === 'string' ? atom.attributeName : ''
          const size = list(atom?.attributeValueIncludedIn).length
          if (name === 'principal.microsoft.id' || name === 'principal.microsoft.groups') principals += size
          else if (name === 'principal.microsoft.aad.approles') entraRoles += size
        }
      }
      return [row(`${collection}/${label}/${policyIndex}.${ruleIndex}`, { collection, role: label, principals, entraRoles })]
    })
  })
}

export const DEVOPS_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Policy', primary: true },
  { key: 'description', label: 'Description' },
  { key: 'version', label: 'Version', type: 'number' },
]

export function devopsRows(body: unknown): SectionRow[] {
  const fields = rec(body)
  return list(fields?.value ?? fields?.values).flatMap((item, index) => {
    const entry = rec(item)
    const name = text(entry?.name, 160) ?? text(entry?.id, 160)
    if (!entry || !name) return []
    return [row(`${name}/${index}`, {
      name,
      description: text(rec(entry.properties)?.description ?? entry.description, 240),
      version: num(entry.version),
    })]
  })
}

export const WORKFLOW_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Workflow', primary: true },
  { key: 'type', label: 'Type' },
  { key: 'enabled', label: 'Enabled' },
  { key: 'triggers', label: 'Triggers', type: 'list' },
  { key: 'updatedAt', label: 'Updated', type: 'date' },
]

export function workflowRows(body: unknown): SectionRow[] {
  return list(rec(body)?.value).flatMap((item, index) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name) return []
    return [row(`${typeof entry.id === 'string' ? entry.id : name}/${index}`, {
      name,
      type: text(entry.type, 60),
      enabled: typeof entry.isEnabled === 'boolean' ? entry.isEnabled : null,
      triggers: strings(list(entry.triggers).map((t) => rec(t)?.type), 80, 10),
      updatedAt: when(entry.lastUpdateTime) ?? when(entry.createdTime),
    })]
  })
}

export const SHARE_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Share', primary: true },
  { key: 'direction', label: 'Direction' },
  { key: 'status', label: 'Status' },
  { key: 'createdAt', label: 'Created', type: 'date' },
]

export function shareRows(direction: 'Sent' | 'Received', body: unknown): SectionRow[] {
  return list(rec(body)?.value).flatMap((item, index) => {
    const entry = rec(item)
    const properties = rec(entry?.properties)
    const name = text(entry?.shareName ?? properties?.displayName ?? properties?.shareName ?? entry?.name, 160)
    if (!entry || !name) return []
    return [row(`${direction}/${name}/${index}`, {
      name,
      direction,
      status: text(properties?.shareStatus ?? properties?.state ?? entry.state ?? entry.status, 60),
      createdAt: when(properties?.createdAt ?? entry.createdAt),
    })]
  })
}

// ── Unified Catalog ─────────────────────────────────────────────────────────

export const DOMAIN_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Governance domain', primary: true },
  { key: 'type', label: 'Type' },
  { key: 'status', label: 'Status' },
  { key: 'parent', label: 'Parent domain' },
  { key: 'description', label: 'Description' },
  { key: 'restricted', label: 'Restricted' },
  { key: 'updatedAt', label: 'Updated', type: 'date' },
]

export interface ParsedDomain {
  id: string
  name: string
  parentId: string | null
  type: string | null
  status: string | null
  description: string | null
  restricted: boolean | null
  updatedAt: string | null
}

export function parseDomains(items: unknown[]): ParsedDomain[] {
  return items.flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name || typeof entry.id !== 'string') return []
    return [{
      id: entry.id,
      name,
      parentId: typeof entry.parentId === 'string' ? entry.parentId : null,
      type: text(entry.type, 40),
      status: text(entry.status, 40),
      description: text(entry.description, 240),
      restricted: typeof entry.isRestricted === 'boolean' ? entry.isRestricted : null,
      updatedAt: when(rec(entry.systemData)?.lastModifiedAt),
    }]
  })
}

export function domainNames(domains: ParsedDomain[]): Map<string, string> {
  return new Map(domains.map((domain) => [domain.id, domain.name]))
}

export function domainRows(domains: ParsedDomain[]): SectionRow[] {
  const names = domainNames(domains)
  return domains.map((domain) =>
    row(domain.id, {
      name: domain.name,
      type: domain.type,
      status: domain.status,
      parent: domain.parentId ? (names.get(domain.parentId) ?? null) : null,
      description: domain.description,
      restricted: domain.restricted,
      updatedAt: domain.updatedAt,
    }),
  )
}

export const DATA_PRODUCT_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Data product', primary: true },
  { key: 'domain', label: 'Domain' },
  { key: 'type', label: 'Type' },
  { key: 'status', label: 'Status' },
  { key: 'endorsed', label: 'Endorsed' },
  { key: 'qualityScore', label: 'Data quality score', type: 'number' },
  { key: 'subscribers', label: 'Active subscribers', type: 'number' },
  { key: 'assets', label: 'Assets', type: 'number' },
  { key: 'frequency', label: 'Update frequency' },
  { key: 'owners', label: 'Owners', type: 'number' },
  { key: 'updatedAt', label: 'Updated', type: 'date' },
]

export function dataProductRows(items: unknown[], domains: Map<string, string>): SectionRow[] {
  return items.flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name || typeof entry.id !== 'string') return []
    return [row(entry.id, {
      name,
      domain: typeof entry.domain === 'string' ? (domains.get(entry.domain) ?? null) : null,
      type: text(entry.type, 60),
      status: text(entry.status, 40),
      endorsed: typeof entry.endorsed === 'boolean' ? entry.endorsed : null,
      qualityScore: num(entry.dataQualityScore),
      subscribers: num(entry.activeSubscriberCount),
      assets: num(rec(entry.additionalProperties)?.assetCount),
      frequency: text(entry.updateFrequency, 40),
      owners: owners(entry.contacts),
      updatedAt: when(rec(entry.systemData)?.lastModifiedAt),
    })]
  })
}

export const TERM_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Term', primary: true },
  { key: 'domain', label: 'Domain' },
  { key: 'status', label: 'Status' },
  { key: 'acronyms', label: 'Acronyms', type: 'list' },
  { key: 'description', label: 'Definition' },
  { key: 'updatedAt', label: 'Updated', type: 'date' },
]

export function termRows(items: unknown[], domains: Map<string, string>): SectionRow[] {
  return items.flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name || typeof entry.id !== 'string') return []
    return [row(entry.id, {
      name,
      domain: typeof entry.domain === 'string' ? (domains.get(entry.domain) ?? null) : null,
      status: text(entry.status, 40),
      acronyms: strings(entry.acronyms, 40, 10),
      description: text(entry.description, 240),
      updatedAt: when(rec(entry.systemData)?.lastModifiedAt),
    })]
  })
}

export const CDE_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Critical data element', primary: true },
  { key: 'domain', label: 'Domain' },
  { key: 'dataType', label: 'Data type' },
  { key: 'status', label: 'Status' },
  { key: 'description', label: 'Description' },
]

export function cdeRows(items: unknown[], domains: Map<string, string>): SectionRow[] {
  return items.flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name || typeof entry.id !== 'string') return []
    return [row(entry.id, {
      name,
      domain: typeof entry.domain === 'string' ? (domains.get(entry.domain) ?? null) : null,
      dataType: text(entry.dataType, 40),
      status: text(entry.status, 40),
      description: text(entry.description, 240),
    })]
  })
}

export const OKR_COLUMNS: SectionColumn[] = [
  { key: 'objective', label: 'Objective', primary: true },
  { key: 'domain', label: 'Domain' },
  { key: 'status', label: 'Status' },
  { key: 'overallStatus', label: 'Progress status' },
  { key: 'progressPct', label: 'Progress toward goal', type: 'percent' },
  { key: 'keyResults', label: 'Key results', type: 'number' },
  { key: 'targetDate', label: 'Target date', type: 'date' },
]

export function okrRows(items: unknown[], domains: Map<string, string>): SectionRow[] {
  return items.flatMap((item) => {
    const entry = rec(item)
    const objective = text(entry?.definition, 240)
    if (!entry || !objective || typeof entry.id !== 'string') return []
    const extra = rec(entry.additionalProperties)
    const progress = num(extra?.overallProgress)
    const goal = num(extra?.overallGoal)
    return [row(entry.id, {
      objective,
      domain: typeof entry.domain === 'string' ? (domains.get(entry.domain) ?? null) : null,
      status: text(entry.status, 40),
      overallStatus: text(extra?.overallStatus, 40),
      progressPct: progress !== null && goal !== null && goal > 0 ? Math.round((progress / goal) * 1000) / 10 : null,
      keyResults: num(extra?.keyResultsCount),
      targetDate: when(entry.targetDate),
    })]
  })
}

export const CATALOG_POLICY_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Policy set', primary: true },
  { key: 'kind', label: 'Kind' },
  { key: 'version', label: 'Version', type: 'number' },
]

export function catalogPolicyRows(body: unknown): SectionRow[] {
  return list(rec(body)?.values).flatMap((item, index) => {
    const entry = rec(item)
    const name = text(entry?.name, 160) ?? text(entry?.id, 160)
    if (!entry || !name) return []
    const properties = rec(entry.properties)
    return [row(`${name}/${index}`, {
      name,
      kind: text(properties?.kind ?? properties?.type, 60),
      version: num(entry.version),
    })]
  })
}

export const DATA_ASSET_COLUMNS: SectionColumn[] = [
  { key: 'name', label: 'Data asset', primary: true },
  { key: 'type', label: 'Type' },
  { key: 'sourceType', label: 'Source type' },
  { key: 'classifications', label: 'Classifications', type: 'list' },
  { key: 'fqn', label: 'Fully qualified name' },
  { key: 'refreshedAt', label: 'Last refreshed', type: 'date' },
]

export function dataAssetRows(items: unknown[]): SectionRow[] {
  return items.flatMap((item) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name || typeof entry.id !== 'string') return []
    const source = rec(entry.source)
    return [row(entry.id, {
      name,
      type: text(entry.type, 60),
      sourceType: text(source?.assetType ?? source?.type, 80),
      classifications: strings(entry.classifications, 100, 12),
      fqn: text(source?.fqn, 200),
      refreshedAt: when(source?.lastRefreshedAt),
    })]
  })
}

export const HEALTH_COLUMNS: SectionColumn[] = [
  { key: 'kind', label: 'Kind' },
  { key: 'name', label: 'Name', primary: true },
  { key: 'group', label: 'Group' },
  { key: 'status', label: 'Status' },
  { key: 'score', label: 'Score', type: 'number' },
  { key: 'targetScore', label: 'Target', type: 'number' },
  { key: 'detail', label: 'Detail' },
  { key: 'refreshedAt', label: 'Last refreshed', type: 'date' },
]

export function healthControlRows(body: unknown): SectionRow[] {
  return list(rec(body)?.value).flatMap((item, index) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name) return []
    return [row(`control/${typeof entry.id === 'string' ? entry.id : name}/${index}`, {
      kind: 'Control',
      name,
      group: text(entry.group, 100),
      status: text(entry.status, 40),
      score: num(entry.score),
      targetScore: num(entry.targetScore),
      detail: text(entry.description, 200),
      refreshedAt: when(entry.lastRefreshed),
    })]
  })
}

export function healthAssessmentRows(body: unknown): SectionRow[] {
  return list(rec(body)?.value).flatMap((item, index) => {
    const entry = rec(item)
    const name = text(entry?.name, 160)
    if (!entry || !name) return []
    return [row(`assessment/${typeof entry.id === 'string' ? entry.id : name}/${index}`, {
      kind: 'Assessment',
      name,
      group: null,
      status: null,
      score: null,
      targetScore: null,
      detail: [text(entry.targetEntityType, 60), `${list(entry.rules).length} rules`].filter(Boolean).join(' · '),
      refreshedAt: null,
    })]
  })
}

// ── Lineage ─────────────────────────────────────────────────────────────────

export function parseLineage(body: unknown, baseGuid: string): { nodes: LineageNode[]; edges: LineageEdge[]; truncated: boolean } {
  const fields = rec(body)
  const map = rec(fields?.guidEntityMap) ?? {}
  const entries = Object.entries(map)
  const nodes: LineageNode[] = entries.slice(0, LINEAGE_LIMITS.maxNodes).flatMap(([guid, value]) => {
    const entry = rec(value)
    if (!entry || !isGuid(guid)) return []
    const attributes = rec(entry.attributes)
    return [{
      guid,
      name: text(attributes?.name, 160) ?? text(entry.displayText, 160) ?? text(attributes?.qualifiedName, 160) ?? guid,
      typeName: text(entry.typeName, 100),
      qualifiedName: text(attributes?.qualifiedName, 300),
      status: text(entry.status, 30),
      classifications: strings(entry.classificationNames, 100, 12),
      isBase: guid === baseGuid || guid === fields?.baseEntityGuid,
    }]
  })
  const known = new Set(nodes.map((node) => node.guid))
  const relations = list(fields?.relations)
  const edges: LineageEdge[] = relations.flatMap((item) => {
    const relation = rec(item)
    const from = relation?.fromEntityId
    const to = relation?.toEntityId
    return typeof from === 'string' && typeof to === 'string' && known.has(from) && known.has(to) ? [{ from, to }] : []
  }).slice(0, LINEAGE_LIMITS.maxNodes * 2)
  return { nodes, edges, truncated: entries.length > LINEAGE_LIMITS.maxNodes }
}
