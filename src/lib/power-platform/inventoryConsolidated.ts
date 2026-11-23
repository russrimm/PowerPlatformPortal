import { z } from 'zod'
import { LAST_USED_TRACKED_TYPES } from '@/lib/power-platform-inventory-api'

export const CONSOLIDATED_INVENTORY_REPORTS = [
  { id: 'resource-landscape', name: 'Resource Landscape', category: 'Counts and distribution' as const,
    description: 'One inventory baseline: resource totals, type distribution, usage coverage, management signals, and searchable resource drilldowns.' },
  { id: 'environment-footprint', name: 'Environment & Regional Footprint', category: 'Counts and distribution' as const,
    description: 'Compare environments and regions, resource composition, environment types, managed state, and gaps in environment metadata.' },
  { id: 'ownership-maker-activity', name: 'Ownership & Maker Activity', category: 'Counts and distribution' as const,
    description: 'Compare reported owners and creators separately, with resource mix, environment and regional reach, recent creation, usage, and attribution gaps.' },
] as const
export type ConsolidatedReportId = typeof CONSOLIDATED_INVENTORY_REPORTS[number]['id']
export const consolidatedViews = ['types', 'environments', 'regions', 'type-region', 'owners', 'creators', 'resources'] as const
export type ConsolidatedView = typeof consolidatedViews[number]
export const CONSOLIDATED_VIEWS: Record<ConsolidatedReportId, readonly ConsolidatedView[]> = {
  'resource-landscape': ['types', 'resources'],
  'environment-footprint': ['environments', 'regions', 'type-region', 'resources'],
  'ownership-maker-activity': ['owners', 'creators', 'resources'],
}
const aliases: Record<string, { id: ConsolidatedReportId; view: ConsolidatedView }> = {
  'total-resource-count': { id: 'resource-landscape', view: 'types' },
  'resource-count-by-type': { id: 'resource-landscape', view: 'types' },
  'resource-by-type-location': { id: 'environment-footprint', view: 'type-region' },
  'resource-count-by-region': { id: 'environment-footprint', view: 'regions' },
  'resource-count-by-environment': { id: 'environment-footprint', view: 'environments' },
  'resources-by-owner': { id: 'ownership-maker-activity', view: 'owners' },
  'top-creators': { id: 'ownership-maker-activity', view: 'creators' },
}
export function resolveConsolidatedReport(id: string | undefined) {
  const report = CONSOLIDATED_INVENTORY_REPORTS.find(item => item.id === id)
  if (report) return { id: report.id, view: CONSOLIDATED_VIEWS[report.id][0] }
  return id && Object.hasOwn(aliases, id) ? aliases[id] : undefined
}
export const consolidatedFiltersSchema = z.object({
  view: z.enum(consolidatedViews).default('types'),
  search: z.string().max(512).default(''),
  resourceType: z.string().max(512).default(''),
  environmentId: z.string().max(512).default(''),
  region: z.string().max(512).default(''),
  ownerId: z.string().max(512).default(''),
  creatorId: z.string().max(512).default(''),
  environmentType: z.string().max(512).default(''),
  managed: z.enum(['all', 'managed', 'unmanaged', 'unknown']).default('all'),
  attribution: z.enum(['all', 'missing-owner', 'missing-creator', 'flow-creator-proxy']).default('all'),
  recordKind: z.enum(['all', 'resources', 'usage']).default('all'),
  days: z.string().regex(/^[1-9]\d{0,2}$/).refine(value => Number(value) <= 365).default('30'),
}).strict()
export type ConsolidatedFilters = z.infer<typeof consolidatedFiltersSchema>
const nullableText = z.string().nullable()
export const inventoryLandscapeResourceSchema = z.object({
  id: z.string(), name: nullableText, displayName: nullableText, resourceType: z.string(),
  recordKind: z.enum(['resource', 'usage']), region: nullableText,
  reportedEnvironmentId: nullableText, environmentId: nullableText, environmentName: nullableText,
  environmentType: nullableText, environmentRegion: nullableText, environmentGroupId: nullableText, environmentGroupName: nullableText,
  environmentManaged: z.boolean().nullable(), environmentResolved: z.boolean(),
  ownerId: nullableText, ownerName: nullableText,
  ownerAttribution: z.enum(['reported', 'flow-creator-proxy', 'not-reported', 'not-applicable']),
  creatorId: nullableText, creatorName: nullableText, creatorApplicable: z.boolean(),
  createdAt: nullableText, lastModifiedAt: nullableText, lastUsed: nullableText,
  usageTracked: z.boolean(), resourceManaged: z.boolean().nullable(), quarantined: z.boolean().nullable(),
  subType: nullableText, status: nullableText, createdIn: nullableText,
})
export type LandscapeResource = z.infer<typeof inventoryLandscapeResourceSchema>
export const consolidatedSnapshotSchema = z.object({
  reportId: z.enum(['resource-landscape', 'environment-footprint', 'ownership-maker-activity']),
  tenantId: z.uuid(), retrievedAt: z.iso.datetime(), resources: z.array(inventoryLandscapeResourceSchema).max(25000),
  coverage: z.object({
    complete: z.boolean(), reason: z.enum(['complete', 'page-limit', 'provider-truncation', 'not-reported']),
    pages: z.number().int().nonnegative(), returnedRows: z.number().int().nonnegative(),
    duplicateRows: z.number().int().nonnegative(), unmatchedUsageRecords: z.number().int().nonnegative(),
    ambiguousUsageRecords: z.number().int().nonnegative(),
  }),
  kql: z.string(),
})
export type ConsolidatedSnapshot = z.infer<typeof consolidatedSnapshotSchema>
export const ENVIRONMENT_RESOURCE = 'microsoft.powerplatform/environments'
export const USAGE_RESOURCE = 'microsoft.powerplatformusage/usages'
export const NOT_REPORTED = 'Not reported'
export const MISSING_FILTER = '__not_reported__'
export const NOT_APPLICABLE_FILTER = '__not_applicable__'
const normalize = (value: string | null) => value?.toLowerCase() ?? ''
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function optionalBoolean(value: unknown): boolean | null {
  if (typeof value === 'string') value = value.trim().toLowerCase()
  if (value === true || value === 1 || value === 'true' || value === '1') return true
  if (value === false || value === 0 || value === 'false' || value === '0') return false
  return null
}
function latestDate(a: string | null, b: unknown): string | null {
  const candidate = text(b)
  if (!candidate || !Number.isFinite(Date.parse(candidate))) return a
  return !a || Date.parse(candidate) > Date.parse(a) ? candidate : a
}

/** Reconcile source records before counting. Never join usage rows onto resources. */
export function reconcileInventoryRecords(rows: Record<string, unknown>[]) {
  const unique = new Map<string, Record<string, unknown>>()
  let duplicateRows = 0
  for (const row of rows) {
    const id = text(row.id)
    if (!id || !text(row.type)) throw new Error('Inventory resource identity or type was missing.')
    const key = id.toLowerCase()
    if (unique.has(key)) duplicateRows++
    else unique.set(key, row)
  }
  const resources: LandscapeResource[] = [...unique.values()].map(row => {
    const resourceType = String(row.type).toLowerCase()
    const usage = resourceType === USAGE_RESOURCE
    const owner = object(row.owner)
    const creator = object(row.createdBy)
    const ownerId = text(row.ownerId) ?? text(owner.id)
    const creatorId = text(creator.id) ?? text(row.createdBy)
    const ownerApplicable = !usage && ![
      'microsoft.powerapps/modeldrivenapps', 'microsoft.powerplatformconnector/connectors',
    ].includes(resourceType)
    return {
      id: String(row.id), name: text(row.name), displayName: text(row.displayName), resourceType,
      recordKind: usage ? 'usage' : 'resource', region: text(row.location),
      reportedEnvironmentId: text(row.reportedEnvironmentId),
      environmentId: resourceType === ENVIRONMENT_RESOURCE ? text(row.name) : text(row.reportedEnvironmentId),
      environmentName: null, environmentType: text(row.environmentType), environmentRegion: null,
      environmentGroupId: text(row.environmentGroupId), environmentGroupName: null, environmentManaged: null, environmentResolved: false,
      ownerId, ownerName: text(owner.displayName) ?? text(owner.userPrincipalName),
      ownerAttribution: !ownerApplicable ? 'not-applicable' : !ownerId ? 'not-reported'
        : resourceType.startsWith('microsoft.powerautomate/') ? 'flow-creator-proxy' : 'reported',
      creatorId, creatorName: text(creator.displayName) ?? text(row.createdByName),
      creatorApplicable: !usage && resourceType !== 'microsoft.powerplatformconnector/connectors',
      createdAt: text(row.createdAt), lastModifiedAt: text(row.lastModifiedAt), lastUsed: latestDate(null, row.lastUsed),
      usageTracked: LAST_USED_TRACKED_TYPES.some(type => type === resourceType) || (!usage && latestDate(null, row.lastUsed) !== null),
      resourceManaged: optionalBoolean(row.isManaged), quarantined: optionalBoolean(row.isQuarantined),
      subType: text(row.subType), status: text(row.status), createdIn: text(row.createdIn),
    }
  })
  const environments = new Map<string, LandscapeResource[]>()
  for (const row of resources.filter(resource => resource.resourceType === ENVIRONMENT_RESOURCE)) {
    for (const key of new Set([normalize(row.name), normalize(row.id)].filter(Boolean))) {
      const entries = environments.get(key)
      if (entries) entries.push(row)
      else environments.set(key, [row])
    }
  }
  for (const row of resources) {
    const matches = environments.get(normalize(row.environmentId))
    const environment = row.resourceType === ENVIRONMENT_RESOURCE ? row : matches?.length === 1 ? matches[0] : undefined
    if (!environment) continue
    row.environmentResolved = true
    row.environmentName = environment.displayName
    row.environmentType = environment.environmentType
    row.environmentRegion = environment.region
    row.environmentManaged = environment.resourceManaged
    row.environmentGroupId = environment.environmentGroupId
  }
  const groups = new Map<string, LandscapeResource[]>()
  for (const row of resources.filter(resource => resource.resourceType === 'microsoft.powerplatform/environmentgroups')) {
    for (const key of new Set([normalize(row.id), normalize(row.name)].filter(Boolean))) {
      const entries = groups.get(key)
      if (entries) entries.push(row)
      else groups.set(key, [row])
    }
  }
  for (const row of resources) {
    const matches = groups.get(normalize(row.environmentGroupId))
    if (matches?.length === 1) row.environmentGroupName = matches[0].displayName
  }
  const targets = new Map<string, LandscapeResource[]>()
  for (const row of resources.filter(resource => resource.recordKind === 'resource')) {
    for (const key of new Set([normalize(row.id), normalize(row.name)].filter(Boolean))) {
      const entries = targets.get(key)
      if (entries) entries.push(row)
      else targets.set(key, [row])
    }
  }
  let unmatchedUsageRecords = 0
  let ambiguousUsageRecords = 0
  for (const raw of unique.values()) {
    if (normalize(text(raw.type)) !== USAGE_RESOURCE) continue
    const matches = (targets.get(normalize(text(raw.usageResourceId))) ?? []).filter(resource =>
      (!text(raw.usageResourceType) || normalize(text(raw.usageResourceType)) === resource.resourceType)
      && (!text(raw.reportedEnvironmentId) || normalize(text(raw.reportedEnvironmentId)) === normalize(resource.environmentId)),
    )
    if (matches.length === 1) {
      matches[0].lastUsed = latestDate(matches[0].lastUsed, raw.lastUsed)
      matches[0].usageTracked = true
    }
    else if (matches.length > 1) ambiguousUsageRecords++
    else unmatchedUsageRecords++
  }
  return { resources, duplicateRows, unmatchedUsageRecords, ambiguousUsageRecords }
}

export function filterLandscapeResources(resources: LandscapeResource[], filters: ConsolidatedFilters) {
  const matches = (value: string | null, filter: string) => !filter
    || (filter === MISSING_FILTER ? !value : normalize(value) === filter.toLowerCase())
  const search = filters.search.trim().toLowerCase()
  const principalMatches = (id: string | null, filter: string, applicable: boolean) => !filter
    || (filter === NOT_APPLICABLE_FILTER ? !applicable : filter === MISSING_FILTER ? applicable && !id : matches(id, filter))
  return resources.filter(row =>
    (!search || Object.values(row).some(value => typeof value === 'string' && value.toLowerCase().includes(search)))
    && matches(row.resourceType, filters.resourceType) && matches(row.environmentId, filters.environmentId)
    && matches(row.region, filters.region)
    && principalMatches(row.ownerId, filters.ownerId, row.ownerAttribution !== 'not-applicable')
    && principalMatches(row.creatorId, filters.creatorId, row.creatorApplicable) && matches(row.environmentType, filters.environmentType)
    && (filters.recordKind === 'all' || (filters.recordKind === 'usage' ? row.recordKind === 'usage' : row.recordKind === 'resource'))
    && (filters.managed === 'all' || (filters.managed === 'unknown' ? row.environmentManaged === null
      : row.environmentManaged === (filters.managed === 'managed')))
    && (filters.attribution === 'all' || (filters.attribution === 'missing-owner' ? row.ownerAttribution === 'not-reported'
      : filters.attribution === 'missing-creator' ? row.creatorApplicable && !row.creatorId
        : row.ownerAttribution === 'flow-creator-proxy')),
  )
}

export function inventoryLandscapeMetrics(rows: LandscapeResource[], days: string, now: number) {
  const resources = rows.filter(row => row.recordKind === 'resource')
  const cutoff = now - Number(days) * 86_400_000
  const withUsage = resources.filter(row => row.usageTracked)
  const usageReported = withUsage.filter(row => row.lastUsed !== null)
  return {
    inventoryRecords: rows.length, resources: resources.length, usageRecords: rows.length - resources.length,
    distinctTypes: new Set(rows.map(row => row.resourceType)).size,
    environments: new Set(rows.flatMap(row => row.environmentId ? [normalize(row.environmentId)] : [])).size,
    regions: new Set(rows.flatMap(row => row.region ? [normalize(row.region)] : [])).size,
    owners: new Set(resources.filter(row => row.ownerAttribution === 'reported' && row.ownerId).map(row => normalize(row.ownerId))).size,
    creators: new Set(resources.flatMap(row => row.creatorApplicable && row.creatorId ? [normalize(row.creatorId)] : [])).size,
    missingOwner: resources.filter(row => row.ownerAttribution === 'not-reported').length,
    flowCreatorProxy: resources.filter(row => row.ownerAttribution === 'flow-creator-proxy').length,
    missingCreator: resources.filter(row => row.creatorApplicable && !row.creatorId).length,
    missingEnvironment: resources.filter(row => !row.environmentId).length,
    unresolvedEnvironment: resources.filter(row => row.environmentId && !row.environmentResolved).length,
    environmentManagementUnknown: resources.filter(row => row.environmentManaged === null).length,
    quarantined: resources.filter(row => row.quarantined === true).length,
    recentCreations: resources.filter(row => row.createdAt && Date.parse(row.createdAt) >= cutoff).length,
    creationUnknown: resources.filter(row => !row.createdAt).length,
    creationInvalid: resources.filter(row => row.createdAt && !Number.isFinite(Date.parse(row.createdAt))).length,
    active: usageReported.filter(row => Date.parse(row.lastUsed!) >= cutoff).length,
    olderUsage: usageReported.filter(row => Date.parse(row.lastUsed!) < cutoff).length,
    usageUnknown: withUsage.length - usageReported.length,
    usageNotApplicable: resources.length - withUsage.length,
  }
}
export interface LandscapeBucket {
  key: string
  label: string
  filter: Partial<ConsolidatedFilters>
  detail: string
  resourceCount: number
  share: number
  typeMix: string
  environments: number
  regions: number
  recentCreations: number
  active: number
  unknownUsage: number
  flowCreatorProxy: number
}
export function resourceTypeLabel(type: string) {
  const labels: Record<string, string> = {
    'microsoft.powerapps/canvasapps': 'Canvas apps',
    'microsoft.powerapps/modeldrivenapps': 'Model-driven apps',
    'microsoft.powerapps/codeapps': 'Code apps',
    'microsoft.powerapps/apps': 'App Builder apps',
    'microsoft.powerautomate/cloudflows': 'Cloud flows',
    'microsoft.powerautomate/agentflows': 'Agent flows',
    'microsoft.powerautomate/m365agentflows': 'M365 workflow agent flows',
    'microsoft.copilotstudio/agents': 'Copilot Studio agents',
    [ENVIRONMENT_RESOURCE]: 'Environments',
    'microsoft.powerplatform/environmentgroups': 'Environment groups',
    'microsoft.powerplatformconnector/connectors': 'Connector catalog records',
    'microsoft.powerpages/sites': 'Power Pages sites',
    [USAGE_RESOURCE]: 'Usage telemetry records',
  }
  if (Object.hasOwn(labels, type)) return labels[type]
  return type.split('/').at(-1)?.replace(/([a-z])([A-Z])/g, '$1 $2') ?? type
}
export function groupLandscapeResources(rows: LandscapeResource[], view: ConsolidatedView, days: string, now: number): LandscapeBucket[] {
  const groups = new Map<string, { rows: LandscapeResource[]; label: string; filter: Partial<ConsolidatedFilters>; detail: string }>()
  for (const row of rows) {
    let value: string | null = null
    let label = ''
    let detail = ''
    let filter: Partial<ConsolidatedFilters> = {}
    switch (view) {
      case 'types': value = row.resourceType; label = resourceTypeLabel(value); detail = value; filter = { resourceType: value }; break
      case 'environments':
        value = row.environmentId
        label = row.environmentName ?? value ?? 'No reported environment / tenant-level'
        detail = value ? `${value} | ${row.environmentType ?? NOT_REPORTED} | Environment region: ${row.environmentRegion ?? NOT_REPORTED} | Managed: ${row.environmentManaged === null ? 'Unknown' : row.environmentManaged ? 'Yes' : 'No'} | Group: ${row.environmentGroupName ?? row.environmentGroupId ?? NOT_REPORTED}${row.environmentResolved ? '' : ' | Environment not resolved'}` : 'May be tenant-level or missing metadata; not proof of an invalid resource.'
        filter = { environmentId: value ?? MISSING_FILTER }; break
      case 'regions': value = row.region; label = value ?? 'No reported resource region'; filter = { region: value ?? MISSING_FILTER }; break
      case 'type-region':
        value = JSON.stringify([row.resourceType, normalize(row.region)])
        label = `${resourceTypeLabel(row.resourceType)} / ${row.region ?? NOT_REPORTED}`
        detail = row.resourceType
        filter = { resourceType: row.resourceType, region: row.region ?? MISSING_FILTER }; break
      case 'owners':
        value = row.ownerAttribution === 'not-applicable' ? '__not_applicable__' : row.ownerId
        label = row.ownerAttribution === 'not-applicable' ? 'Owner not applicable' : row.ownerName ?? row.ownerId ?? 'No reported owner ID'
        detail = row.ownerAttribution === 'not-applicable' ? 'Includes types without supported owner metadata.' : row.ownerId ?? 'Missing attribution is not proof of an orphaned resource.'
        filter = { ownerId: row.ownerAttribution === 'not-applicable' ? NOT_APPLICABLE_FILTER : row.ownerId ?? MISSING_FILTER }; break
      case 'creators':
        value = !row.creatorApplicable ? '__not_applicable__' : row.creatorId
        label = !row.creatorApplicable ? 'Creator not applicable' : row.creatorName ?? row.creatorId ?? 'No reported creator ID'
        detail = row.creatorId ?? 'Creation and current ownership are different.'
        filter = { creatorId: row.creatorApplicable ? row.creatorId ?? MISSING_FILTER : NOT_APPLICABLE_FILTER }; break
      case 'resources': continue
    }
    const key = normalize(value)
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else groups.set(key, { rows: [row], label, filter, detail })
  }
  return [...groups].map(([key, group]) => {
    const metrics = inventoryLandscapeMetrics(group.rows, days, now)
    const mix = new Map<string, number>()
    for (const row of group.rows) mix.set(row.resourceType, (mix.get(row.resourceType) ?? 0) + 1)
    return {
      key, label: group.label, detail: group.detail, filter: group.filter,
      resourceCount: group.rows.length, share: rows.length ? group.rows.length / rows.length : 0,
      typeMix: [...mix].sort((a, b) => b[1] - a[1]).map(([type, count]) => `${resourceTypeLabel(type)}: ${count}`).join('; '),
      environments: metrics.environments, regions: metrics.regions, recentCreations: metrics.recentCreations,
      active: metrics.active, unknownUsage: metrics.usageUnknown,
      flowCreatorProxy: metrics.flowCreatorProxy,
    }
  }).sort((a, b) => b.resourceCount - a.resourceCount || a.key.localeCompare(b.key))
}
