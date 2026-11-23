import 'server-only'

import {
  buildDataverseUrl,
  DataverseReadError,
  dataverseGet,
  dataverseGetAllPages,
} from './dataverseRead.server'
import {
  asBoolean,
  asString,
  componentTypeLabel,
  connectionReferenceReadiness,
  connectorDisplayName,
  ENVIRONMENT_VARIABLE_TYPE_LABELS,
  environmentVariableReadiness,
  formattedValue,
  type ComponentCategory,
  type ComponentItem,
  type DataverseRow,
  type SolutionComponents,
} from './solution-metadata'

const FILTER_BATCH = 25
const COMPONENT_PAGE_SIZE = 5000
const COMPONENT_PAGE_CAP = 20

type HydratedItem = Omit<ComponentItem, 'resolved'>

interface Hydrator {
  label: string
  set: string
  /** True for metadata sets (`EntityDefinitions`), which are read one row at a time. */
  metadata?: boolean
  idField?: string
  select: string
  expand?: string
  map: (row: DataverseRow) => HydratedItem
}

function displayLabel(row: DataverseRow | undefined): string | undefined {
  const display = row?.DisplayName as { UserLocalizedLabel?: { Label?: string }; LocalizedLabels?: { Label?: string }[] } | undefined
  return display?.UserLocalizedLabel?.Label || display?.LocalizedLabels?.[0]?.Label
}

function managed(row: DataverseRow): boolean {
  return !!row.ismanaged
}

function modified(row: DataverseRow): string | undefined {
  return asString(row.modifiedon)
}

const CONNECTION_REFERENCE: Hydrator = {
  label: 'Connection references',
  set: 'connectionreferences',
  idField: 'connectionreferenceid',
  select: 'connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,connectionid,statecode,ismanaged,modifiedon',
  map: (e) => ({
    id: asString(e.connectionreferenceid) ?? '',
    displayName: asString(e.connectionreferencedisplayname) ?? asString(e.connectionreferencelogicalname),
    secondary: connectorDisplayName(asString(e.connectorid)) ?? asString(e.connectorid),
    managed: managed(e),
    modifiedOn: modified(e),
    state: formattedValue(e, 'statecode'),
    readiness: connectionReferenceReadiness(asString(e.connectionid), e.statecode === 0 || e.statecode === undefined),
  }),
}

const CONNECTOR: Hydrator = {
  label: 'Connectors',
  set: 'connectors',
  idField: 'connectorid',
  select: 'connectorid,name,displayname,connectortype,ismanaged,modifiedon,statecode',
  map: (e) => ({
    id: asString(e.connectorid) ?? '',
    displayName: asString(e.displayname) ?? asString(e.name),
    secondary: formattedValue(e, 'connectortype') ?? asString(e.name),
    managed: managed(e),
    modifiedOn: modified(e),
    state: formattedValue(e, 'statecode'),
  }),
}

const BOT: Hydrator = {
  label: 'Copilot Studio agents',
  set: 'bots',
  idField: 'botid',
  select: 'botid,name,schemaname,ismanaged,modifiedon,statecode',
  map: (e) => ({
    id: asString(e.botid) ?? '',
    displayName: asString(e.name),
    secondary: asString(e.schemaname),
    managed: managed(e),
    modifiedOn: modified(e),
    state: formattedValue(e, 'statecode'),
  }),
}

const BOT_COMPONENT: Hydrator = {
  label: 'Copilot Studio agent components',
  set: 'botcomponents',
  idField: 'botcomponentid',
  select: 'botcomponentid,name,schemaname,componenttype,ismanaged,modifiedon,statecode',
  map: (e) => ({
    id: asString(e.botcomponentid) ?? '',
    displayName: asString(e.name),
    secondary: formattedValue(e, 'componenttype') ?? asString(e.schemaname),
    managed: managed(e),
    modifiedOn: modified(e),
    state: formattedValue(e, 'statecode'),
  }),
}

/** Hydrators for component types whose numeric value is fixed across environments. */
const STATIC_HYDRATORS: Readonly<Record<number, Hydrator>> = {
  1: {
    label: 'Tables',
    set: 'EntityDefinitions',
    metadata: true,
    select: 'MetadataId,LogicalName,SchemaName,DisplayName,IsManaged',
    map: (e) => ({
      id: asString(e.MetadataId) ?? '',
      displayName: displayLabel(e) || asString(e.LogicalName),
      secondary: asString(e.LogicalName),
      managed: !!e.IsManaged,
    }),
  },
  9: {
    label: 'Choices (global option sets)',
    set: 'GlobalOptionSetDefinitions',
    metadata: true,
    select: 'MetadataId,Name,DisplayName,IsManaged',
    map: (e) => ({
      id: asString(e.MetadataId) ?? '',
      displayName: displayLabel(e) || asString(e.Name),
      secondary: asString(e.Name),
      managed: !!e.IsManaged,
    }),
  },
  20: {
    label: 'Security roles',
    set: 'roles',
    idField: 'roleid',
    select: 'roleid,name,ismanaged,modifiedon',
    map: (e) => ({ id: asString(e.roleid) ?? '', displayName: asString(e.name), managed: managed(e), modifiedOn: modified(e) }),
  },
  26: {
    label: 'Views',
    set: 'savedqueries',
    idField: 'savedqueryid',
    select: 'savedqueryid,name,returnedtypecode,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.savedqueryid) ?? '',
      displayName: asString(e.name),
      secondary: asString(e.returnedtypecode),
      managed: managed(e),
      modifiedOn: modified(e),
    }),
  },
  29: {
    label: 'Cloud flows & workflows',
    set: 'workflows',
    idField: 'workflowid',
    select: 'workflowid,name,category,statecode,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.workflowid) ?? '',
      displayName: asString(e.name),
      secondary: formattedValue(e, 'category'),
      managed: managed(e),
      modifiedOn: modified(e),
      state: formattedValue(e, 'statecode'),
    }),
  },
  31: {
    label: 'Reports',
    set: 'reports',
    idField: 'reportid',
    select: 'reportid,name,ismanaged,modifiedon',
    map: (e) => ({ id: asString(e.reportid) ?? '', displayName: asString(e.name), managed: managed(e), modifiedOn: modified(e) }),
  },
  36: {
    label: 'Email templates',
    set: 'templates',
    idField: 'templateid',
    select: 'templateid,title,ismanaged,modifiedon',
    map: (e) => ({ id: asString(e.templateid) ?? '', displayName: asString(e.title), managed: managed(e), modifiedOn: modified(e) }),
  },
  59: {
    label: 'Charts',
    set: 'savedqueryvisualizations',
    idField: 'savedqueryvisualizationid',
    select: 'savedqueryvisualizationid,name,primaryentitytypecode,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.savedqueryvisualizationid) ?? '',
      displayName: asString(e.name),
      secondary: asString(e.primaryentitytypecode),
      managed: managed(e),
      modifiedOn: modified(e),
    }),
  },
  60: {
    label: 'Forms',
    set: 'systemforms',
    idField: 'formid',
    select: 'formid,name,objecttypecode,type,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.formid) ?? '',
      displayName: asString(e.name),
      secondary: [asString(e.objecttypecode), formattedValue(e, 'type')].filter(Boolean).join(' · ') || undefined,
      managed: managed(e),
      modifiedOn: modified(e),
    }),
  },
  61: {
    label: 'Web resources',
    set: 'webresourceset',
    idField: 'webresourceid',
    select: 'webresourceid,name,displayname,webresourcetype,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.webresourceid) ?? '',
      displayName: asString(e.displayname) ?? asString(e.name),
      secondary: formattedValue(e, 'webresourcetype') ?? asString(e.name),
      managed: managed(e),
      modifiedOn: modified(e),
    }),
  },
  62: {
    label: 'Site maps',
    set: 'sitemaps',
    idField: 'sitemapid',
    select: 'sitemapid,sitemapname,ismanaged,modifiedon',
    map: (e) => ({ id: asString(e.sitemapid) ?? '', displayName: asString(e.sitemapname), managed: managed(e), modifiedOn: modified(e) }),
  },
  80: {
    label: 'Model-driven apps',
    set: 'appmodules',
    idField: 'appmoduleid',
    select: 'appmoduleid,name,uniquename,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.appmoduleid) ?? '',
      displayName: asString(e.name),
      secondary: asString(e.uniquename),
      managed: managed(e),
      modifiedOn: modified(e),
    }),
  },
  91: {
    label: 'Plug-in assemblies',
    set: 'pluginassemblies',
    idField: 'pluginassemblyid',
    select: 'pluginassemblyid,name,version,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.pluginassemblyid) ?? '',
      displayName: asString(e.name),
      secondary: asString(e.version),
      managed: managed(e),
      modifiedOn: modified(e),
    }),
  },
  92: {
    label: 'SDK message processing steps',
    set: 'sdkmessageprocessingsteps',
    idField: 'sdkmessageprocessingstepid',
    select: 'sdkmessageprocessingstepid,name,statecode,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.sdkmessageprocessingstepid) ?? '',
      displayName: asString(e.name),
      managed: managed(e),
      modifiedOn: modified(e),
      state: formattedValue(e, 'statecode'),
    }),
  },
  95: {
    label: 'Service endpoints',
    set: 'serviceendpoints',
    idField: 'serviceendpointid',
    select: 'serviceendpointid,name,ismanaged,modifiedon',
    map: (e) => ({ id: asString(e.serviceendpointid) ?? '', displayName: asString(e.name), managed: managed(e), modifiedOn: modified(e) }),
  },
  300: {
    label: 'Canvas apps',
    set: 'canvasapps',
    idField: 'canvasappid',
    select: 'canvasappid,name,displayname,status,appversion,ismanaged,modifiedon',
    map: (e) => ({
      id: asString(e.canvasappid) ?? '',
      displayName: asString(e.displayname) ?? asString(e.name),
      secondary: asString(e.appversion),
      managed: managed(e),
      modifiedOn: modified(e),
      state: formattedValue(e, 'status'),
    }),
  },
  372: CONNECTOR,
  380: {
    label: 'Environment variables',
    set: 'environmentvariabledefinitions',
    idField: 'environmentvariabledefinitionid',
    select: 'environmentvariabledefinitionid,schemaname,displayname,type,defaultvalue,ismanaged,modifiedon',
    expand: 'environmentvariabledefinition_environmentvariablevalue($select=environmentvariablevalueid)',
    map: (e) => {
      const typeCode = typeof e.type === 'number' ? e.type : undefined
      const values = e.environmentvariabledefinition_environmentvariablevalue
      const hasCurrent = Array.isArray(values) && values.length > 0
      const hasDefault = typeof e.defaultvalue === 'string' && e.defaultvalue.length > 0
      return {
        id: asString(e.environmentvariabledefinitionid) ?? '',
        displayName: asString(e.displayname) ?? asString(e.schemaname),
        secondary:
          formattedValue(e, 'type') ??
          (typeCode === undefined ? undefined : ENVIRONMENT_VARIABLE_TYPE_LABELS[typeCode]) ??
          asString(e.schemaname),
        managed: managed(e),
        modifiedOn: modified(e),
        readiness: environmentVariableReadiness(hasDefault, hasCurrent),
      }
    },
  },
}

/**
 * Legacy mapping kept for organizations that return no component-type label.
 * The Dataverse reference lists 371 as a connector, so a server label always wins.
 */
const FALLBACK_BY_TYPE: Readonly<Record<number, Hydrator>> = {
  371: CONNECTION_REFERENCE,
  10112: BOT,
}

/**
 * Pick a hydrator. Table-backed component types above 10000 differ between
 * environments, so the server's own type label decides whenever it is present.
 */
export function pickHydrator(type: number, serverLabel?: string): Hydrator | undefined {
  const text = serverLabel?.trim().toLowerCase()
  if (text) {
    if (text.includes('connection reference')) return CONNECTION_REFERENCE
    if (text === 'connector') return CONNECTOR
    if (/(bot|copilot|agent) component/.test(text)) return BOT_COMPONENT
    if (/^(bot|chatbot|copilot|agent)$/.test(text)) return BOT
  }
  return STATIC_HYDRATORS[type] ?? FALLBACK_BY_TYPE[type]
}

function cleanGuid(value: unknown): string {
  return String(value ?? '').replace(/[{}]/g, '').toLowerCase()
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

interface HydrationResult {
  items: HydratedItem[]
  failed: boolean
}

async function hydrate(instanceUrl: string, token: string, hydrator: Hydrator, ids: string[]): Promise<HydrationResult> {
  const items: HydratedItem[] = []
  let failed = false
  for (const batch of chunk(ids, FILTER_BATCH)) {
    if (hydrator.metadata) {
      // Metadata sets do not support `or` filters reliably; read each row (the sets are small).
      const results = await Promise.all(
        batch.map(async (id) => {
          try {
            const row = await dataverseGet<DataverseRow>(
              buildDataverseUrl(instanceUrl, `${hydrator.set}(${id})`, { $select: hydrator.select }),
              token,
            )
            return hydrator.map(row)
          } catch (error) {
            if (error instanceof DataverseReadError && error.status === 404) return null
            failed = true
            return null
          }
        }),
      )
      for (const item of results) if (item) items.push(item)
      continue
    }

    try {
      const json = await dataverseGet<{ value?: DataverseRow[] }>(
        buildDataverseUrl(instanceUrl, hydrator.set, {
          $select: hydrator.select,
          $expand: hydrator.expand,
          $filter: batch.map((id) => `${hydrator.idField} eq ${id}`).join(' or '),
        }),
        token,
      )
      for (const row of json.value ?? []) items.push(hydrator.map(row))
    } catch {
      failed = true
    }
  }
  return { items, failed }
}

/** Every ID keeps a row: unresolved IDs show as such instead of vanishing from the category. */
function mergeResolved(ids: string[], hydrated: HydratedItem[], failed: boolean): ComponentItem[] {
  const byId = new Map(hydrated.map((item) => [cleanGuid(item.id), item]))
  const items = ids.map<ComponentItem>((id) => {
    const found = byId.get(id)
    if (found) return { ...found, id, resolved: true }
    return { id, displayName: id, secondary: failed ? 'Lookup failed' : 'Details not found', resolved: false }
  })
  return items.sort((a, b) => {
    if (a.resolved !== b.resolved) return a.resolved ? -1 : 1
    return (a.displayName || '').localeCompare(b.displayName || '')
  })
}

interface SolutionComponentRow extends DataverseRow {
  objectid?: string
  componenttype?: number | string
}

export interface LoadSolutionComponentsInput {
  instanceUrl: string
  token: string
  solutionId: string
}

export async function loadSolutionComponents(input: LoadSolutionComponentsInput): Promise<SolutionComponents> {
  const { instanceUrl, token, solutionId } = input

  const [componentRows, solutionRow] = await Promise.all([
    dataverseGetAllPages<SolutionComponentRow>(
      buildDataverseUrl(instanceUrl, 'solutioncomponents', {
        $select: 'objectid,componenttype,rootcomponentbehavior,ismetadata',
        $filter: `_solutionid_value eq ${solutionId}`,
      }),
      token,
      { maxPageSize: COMPONENT_PAGE_SIZE, maxPages: COMPONENT_PAGE_CAP },
    ),
    dataverseGet<DataverseRow>(
      buildDataverseUrl(instanceUrl, `solutions(${solutionId})`, {
        $select: 'solutionid,solutionidunique,uniquename,friendlyname,version,ismanaged',
      }),
      token,
    ).catch(() => null),
  ])

  const groups = new Map<number, { serverLabel?: string; ids: Set<string> }>()
  for (const row of componentRows.rows) {
    const type = Number(row.componenttype)
    if (!Number.isFinite(type)) continue
    const id = cleanGuid(row.objectid)
    if (!id) continue
    const group = groups.get(type) ?? { serverLabel: formattedValue(row, 'componenttype'), ids: new Set<string>() }
    group.ids.add(id)
    groups.set(type, group)
  }

  const categories = await Promise.all(
    [...groups].map(async ([type, group]): Promise<ComponentCategory> => {
      const ids = [...group.ids]
      const hydrator = pickHydrator(type, group.serverLabel)
      if (!hydrator) {
        return {
          componentType: type,
          label: componentTypeLabel(type, group.serverLabel),
          hydrated: false,
          count: ids.length,
          resolvedCount: 0,
          hydrationFailed: false,
          items: ids.map((id) => ({ id, displayName: id, resolved: false })),
        }
      }
      const { items, failed } = await hydrate(instanceUrl, token, hydrator, ids)
      const merged = mergeResolved(ids, items, failed)
      return {
        componentType: type,
        label: hydrator.label,
        hydrated: true,
        count: ids.length,
        resolvedCount: merged.filter((item) => item.resolved).length,
        hydrationFailed: failed,
        items: merged,
      }
    }),
  )

  categories.sort((a, b) => {
    if (a.hydrated !== b.hydrated) return a.hydrated ? -1 : 1
    if (b.count !== a.count) return b.count - a.count
    return a.label.localeCompare(b.label)
  })

  return {
    solutionId,
    solution: solutionRow
      ? {
          solutionid: asString(solutionRow.solutionid) ?? solutionId,
          solutionidunique: asString(solutionRow.solutionidunique),
          uniquename: asString(solutionRow.uniquename),
          friendlyname: asString(solutionRow.friendlyname),
          version: asString(solutionRow.version),
          ismanaged: asBoolean(solutionRow.ismanaged),
        }
      : null,
    total: componentRows.rows.length,
    categoryCount: categories.length,
    truncated: componentRows.truncated,
    categories,
  }
}
