import 'server-only'
import { walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import { fetchWithTimeout, isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import {
  asString,
  componentTypeLabel,
  formattedValue,
  holdingSolutionUniqueName,
  normalizeDependencyRow,
  normalizeSolutionRow,
  SOLUTION_CORE_COLUMNS,
  SOLUTION_DETAIL_COLUMNS,
  SOLUTION_PUBLISHER_EXPAND,
  SOLUTION_UNIQUE_NAME_RE,
  type DataverseRow,
} from '@/lib/power-platform/solution-metadata'
import { pickHydrator } from '@/lib/power-platform/solution-components.server'
import { describePublish } from './publish'
import type { LiveEnvironmentVariable } from './envvars'
import { SECRET_TYPE_CODE } from './envvars'
import type {
  CanvasEngineInfo,
  ComponentTimestamp,
  ConnectionReferenceSummary,
  DependencyEntry,
  LiveMetadata,
  LiveSectionStatus,
} from './types'

/**
 * Read-only Dataverse metadata for one solution.
 *
 * Every call here is a GET against the validated organization origin with the
 * signed-in user's delegated token, with redirects refused. Nothing is created,
 * updated, published or deleted. The calls are:
 *
 *   solutions(<id>) and solutions?$filter=_parentsolutionid_value / uniquename
 *   RetrieveMissingDependencies(SolutionUniqueName='<name>')
 *   solutioncomponents?$filter=_solutionid_value eq <id>
 *   canvasapps, appmodules, workflows, bots, webresourceset (by component id)
 *   environmentvariabledefinitions, environmentvariablevalues (by id)
 *   connectionreferences (by id)
 *
 * Environment variable secret values are never requested: the definition read
 * does not select `defaultvalue`, and the value read selects `value` only for
 * definitions whose `type` is not Secret.
 */

const ID_BATCH = 25
const MAX_IDS_PER_SET = 500
const COMPONENT_PAGE_SIZE = 5000
const COMPONENT_PAGE_CAP = 20
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class LiveReadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'LiveReadError'
  }
}

export interface Reader {
  origin: string
  token: string
  signal?: AbortSignal
}

export function url(origin: string, resource: string, query: Record<string, string | undefined> = {}): string {
  const parts = Object.entries(query)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
  return `${origin}/api/data/v9.2/${resource}${parts.length ? `?${parts.join('&')}` : ''}`
}

export async function get<T>(reader: Reader, target: string, options: { timeoutMs?: number; pageSize?: number } = {}): Promise<T> {
  if (new URL(target).origin !== new URL(reader.origin).origin) {
    throw new LiveReadError('Refused a request outside the selected organization.', 400)
  }
  reader.signal?.throwIfAborted()
  const prefer = ['odata.include-annotations="OData.Community.Display.V1.FormattedValue"']
  if (options.pageSize) prefer.push(`odata.maxpagesize=${options.pageSize}`)
  const response = await fetchWithTimeout(target, {
    redirect: 'error',
    cache: 'no-store',
    signal: reader.signal,
    headers: {
      Authorization: `Bearer ${reader.token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      Prefer: prefer.join(','),
    },
  }, { timeoutMs: options.timeoutMs })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new LiveReadError('Dataverse did not return the requested data.', response.status)
  }
  try {
    return (await response.json()) as T
  } catch {
    throw new LiveReadError('Dataverse returned an unreadable response.', 502)
  }
}

export async function getAll(reader: Reader, target: string): Promise<{ rows: DataverseRow[]; truncated: boolean }> {
  const walk = await walkODataPages<DataverseRow>({
    initialUrl: target,
    allowedOrigin: reader.origin,
    pathPrefix: new URL(target).pathname,
    maxPages: COMPONENT_PAGE_CAP,
    label: 'solution-analysis',
    fetchPage: (page) => get<ODataPage<DataverseRow>>(reader, page, { pageSize: COMPONENT_PAGE_SIZE }),
  })
  if (walk.stopReason === 'invalid_next_link') throw new LiveReadError('Dataverse returned an unexpected continuation link.', 502)
  return { rows: walk.items, truncated: walk.truncated }
}

function failureDetail(label: string, error: unknown): string {
  if (isUpstreamTimeoutError(error)) return `${label} timed out.`
  if (error instanceof LiveReadError) {
    if (error.status === 401 || error.status === 403) return `You do not have permission to read ${label.toLowerCase()}.`
    if (error.status === 404) return `${label} is not available in this environment.`
  }
  return `${label} could not be read.`
}

function chunk<T>(values: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size))
  return out
}

async function readByIds(
  reader: Reader,
  set: string,
  idField: string,
  select: string,
  ids: string[],
): Promise<DataverseRow[]> {
  const rows: DataverseRow[] = []
  for (const batch of chunk(ids.filter((id) => GUID.test(id)), ID_BATCH)) {
    const json = await get<{ value?: DataverseRow[] }>(reader, url(reader.origin, set, {
      $select: select,
      $filter: batch.map((id) => `${idField} eq ${id}`).join(' or '),
    }))
    rows.push(...(json.value ?? []))
  }
  return rows
}

function engineFromCanvasRow(row: DataverseRow): CanvasEngineInfo {
  return {
    createdByClientVersion: asString(row.createdbyclientversion),
    minClientVersion: asString(row.minclientversion),
    appVersion: typeof row.appversion === 'string' ? row.appversion.slice(0, 200) : undefined,
    sources: ['canvasapp.createdbyclientversion', 'canvasapp.minclientversion', 'canvasapp.appversion'],
  }
}

const CANVAS_SELECT = 'canvasappid,name,displayname,status,appversion,createdbyclientversion,minclientversion,lastpublishtime,lastmodifiedtime,ismanaged'
const CANVAS_LEGACY_SELECT = 'canvasappid,name,displayname,status,appversion,ismanaged,modifiedon'
const FLOW_STATES: Record<number, string> = { 0: 'Draft', 1: 'Activated', 2: 'Suspended' }
const CLOUD_FLOW_CATEGORY = 5

export interface LiveReadResult {
  live: LiveMetadata
  environmentVariables: LiveEnvironmentVariable[]
  connectionReferences: ConnectionReferenceSummary[]
  uniqueName?: string
  isManaged?: boolean
}

/** The solution row is required; every other section reports its own outcome. */
export async function readLiveMetadata(input: { origin: string; token: string; solutionId: string; signal?: AbortSignal }): Promise<LiveReadResult> {
  const reader: Reader = { origin: input.origin.replace(/\/+$/, ''), token: input.token, signal: input.signal }
  if (!GUID.test(input.solutionId)) throw new LiveReadError('Invalid solution.', 400)
  const sections: LiveSectionStatus[] = []
  const note = (name: string, status: LiveSectionStatus['status'], detail?: string, truncated?: boolean) =>
    sections.push({ name, status, ...(detail ? { detail } : {}), ...(truncated ? { truncated } : {}) })

  // 1. The solution record (required).
  let row: DataverseRow
  try {
    row = await get<DataverseRow>(reader, url(reader.origin, `solutions(${input.solutionId})`, {
      $select: SOLUTION_DETAIL_COLUMNS.join(','), $expand: SOLUTION_PUBLISHER_EXPAND,
    }))
  } catch (error) {
    if (!(error instanceof LiveReadError) || error.status !== 400) throw error
    row = await get<DataverseRow>(reader, url(reader.origin, `solutions(${input.solutionId})`, {
      $select: SOLUTION_CORE_COLUMNS.join(','), $expand: SOLUTION_PUBLISHER_EXPAND,
    }))
  }
  const solution = normalizeSolutionRow(row, input.solutionId)
  note('Solution record', 'ok', 'solution columns including publisher, installedon and modifiedon.')

  // 2. Patches and staged upgrade.
  let patchCount: number | undefined
  let hasStagedUpgrade: boolean | undefined
  try {
    const patches = await get<{ value?: DataverseRow[] }>(reader, url(reader.origin, 'solutions', {
      $select: 'solutionid', $filter: `_parentsolutionid_value eq ${input.solutionId}`, $top: '50',
    }))
    patchCount = patches.value?.length ?? 0
    note('Patches', 'ok')
  } catch (error) {
    note('Patches', 'failed', failureDetail('Patches', error))
  }
  if (solution.uniqueName && SOLUTION_UNIQUE_NAME_RE.test(solution.uniqueName)) {
    try {
      const holding = await get<{ value?: DataverseRow[] }>(reader, url(reader.origin, 'solutions', {
        $select: 'solutionid', $filter: `uniquename eq '${holdingSolutionUniqueName(solution.uniqueName)}'`, $top: '1',
      }))
      hasStagedUpgrade = (holding.value?.length ?? 0) > 0
      note('Staged upgrade', 'ok')
    } catch (error) {
      note('Staged upgrade', 'failed', failureDetail('Staged upgrade', error))
    }
  }

  // 3. Missing dependencies.
  const dependencies: DependencyEntry[] = []
  if (solution.uniqueName && SOLUTION_UNIQUE_NAME_RE.test(solution.uniqueName)) {
    try {
      const result = await get<{ value?: DataverseRow[] }>(
        reader,
        url(reader.origin, `RetrieveMissingDependencies(SolutionUniqueName='${solution.uniqueName}')`),
        { timeoutMs: 60_000 },
      )
      for (const entry of (result.value ?? []).slice(0, 500).map(normalizeDependencyRow)) {
        dependencies.push({
          requiredComponent: `${entry.requiredComponentTypeLabel ?? 'Component'} ${(entry.requiredComponentId ?? '').slice(0, 8)}`.trim(),
          requiredType: entry.requiredComponentTypeLabel,
          dependentComponent: entry.dependentComponentId ? `${entry.dependentComponentTypeLabel ?? 'Component'} ${entry.dependentComponentId.slice(0, 8)}` : undefined,
          dependentType: entry.dependentComponentTypeLabel,
        })
      }
      note('Missing dependencies', 'ok', 'RetrieveMissingDependencies.')
    } catch (error) {
      note('Missing dependencies', 'failed', failureDetail('Missing dependencies', error))
    }
  }

  // 4. Components, grouped by type.
  const counts = new Map<string, number>()
  const idsBySet = new Map<string, string[]>()
  let totalComponents = 0
  let componentsTruncated = false
  try {
    const { rows, truncated } = await getAll(reader, url(reader.origin, 'solutioncomponents', {
      $select: 'objectid,componenttype', $filter: `_solutionid_value eq ${input.solutionId}`,
    }))
    componentsTruncated = truncated
    totalComponents = rows.length
    const groups = new Map<number, { label?: string; ids: Set<string> }>()
    for (const component of rows) {
      const type = Number(component.componenttype)
      const id = String(component.objectid ?? '').replace(/[{}]/g, '').toLowerCase()
      if (!Number.isFinite(type) || !id) continue
      const group = groups.get(type) ?? { label: formattedValue(component, 'componenttype'), ids: new Set<string>() }
      group.ids.add(id)
      groups.set(type, group)
    }
    for (const [type, group] of groups) {
      const label = componentTypeLabel(type, group.label)
      counts.set(label, (counts.get(label) ?? 0) + group.ids.size)
      const set = pickHydrator(type, group.label)?.set
      if (set) idsBySet.set(set, [...(idsBySet.get(set) ?? []), ...group.ids])
    }
    note('Components', 'ok', `${totalComponents.toLocaleString('en-US')} component rows.`, truncated)
  } catch (error) {
    note('Components', 'failed', failureDetail('Components', error))
  }

  const timestamps: ComponentTimestamp[] = []
  const canvasApps: LiveMetadata['canvasApps'] = []
  const environmentVariables: LiveEnvironmentVariable[] = []
  const connectionReferences: ConnectionReferenceSummary[] = []
  const idsFor = (set: string) => {
    const ids = idsBySet.get(set) ?? []
    return { ids: ids.slice(0, MAX_IDS_PER_SET), truncated: ids.length > MAX_IDS_PER_SET }
  }

  const tasks: Promise<void>[] = []

  // Canvas apps: engine fields and publish times.
  tasks.push((async () => {
    const { ids, truncated } = idsFor('canvasapps')
    if (ids.length === 0) return
    try {
      let rows: DataverseRow[]
      let limited = false
      try {
        rows = await readByIds(reader, 'canvasapps', 'canvasappid', CANVAS_SELECT, ids)
      } catch (error) {
        if (!(error instanceof LiveReadError) || error.status !== 400) throw error
        rows = await readByIds(reader, 'canvasapps', 'canvasappid', CANVAS_LEGACY_SELECT, ids)
        limited = true
      }
      for (const app of rows) {
        const name = asString(app.name) ?? ''
        const publish = describePublish({
          lastPublished: asString(app.lastpublishtime),
          lastModified: asString(app.lastmodifiedtime) ?? asString(app.modifiedon),
          publishedSource: limited ? undefined : 'canvasapp.lastpublishtime',
          modifiedSource: limited ? 'canvasapp.modifiedon' : 'canvasapp.lastmodifiedtime',
        })
        canvasApps.push({
          id: asString(app.canvasappid) ?? '',
          name,
          displayName: typeof app.displayname === 'string' ? app.displayname.slice(0, 200) : undefined,
          status: typeof app.status === 'string' ? app.status.slice(0, 40) : undefined,
          engine: limited ? { sources: [] } : engineFromCanvasRow(app),
          publish,
        })
        timestamps.push({
          kind: 'canvas-app', id: asString(app.canvasappid) ?? '', name: (typeof app.displayname === 'string' && app.displayname) || name,
          managed: app.ismanaged === true, publish,
        })
      }
      note('Canvas apps', 'ok', limited ? 'This organization returned only the older column set; publish and client version fields are unavailable.' : 'canvasapp engine and publish columns.', truncated)
    } catch (error) {
      note('Canvas apps', 'failed', failureDetail('Canvas apps', error))
    }
  })())

  // Model-driven apps.
  tasks.push((async () => {
    const { ids, truncated } = idsFor('appmodules')
    if (ids.length === 0) return
    try {
      const rows = await readByIds(reader, 'appmodules', 'appmoduleid', 'appmoduleid,name,uniquename,publishedon,modifiedon,statecode,ismanaged', ids)
      for (const app of rows) {
        timestamps.push({
          kind: 'model-driven-app', id: asString(app.appmoduleid) ?? '', name: asString(app.name) ?? asString(app.uniquename) ?? '',
          managed: app.ismanaged === true,
          publish: describePublish({
            lastPublished: asString(app.publishedon), lastModified: asString(app.modifiedon),
            publishedSource: 'appmodule.publishedon', modifiedSource: 'appmodule.modifiedon',
          }),
        })
      }
      note('Model-driven apps', 'ok', 'appmodule.publishedon and appmodule.modifiedon.', truncated)
    } catch (error) {
      note('Model-driven apps', 'failed', failureDetail('Model-driven apps', error))
    }
  })())

  // Cloud flows (workflows with category 5).
  tasks.push((async () => {
    const { ids, truncated } = idsFor('workflows')
    if (ids.length === 0) return
    try {
      const rows = await readByIds(reader, 'workflows', 'workflowid', 'workflowid,name,category,statecode,statuscode,modifiedon,createdon,ismanaged', ids)
      for (const flow of rows) {
        if (Number(flow.category) !== CLOUD_FLOW_CATEGORY) continue
        const stateCode = typeof flow.statecode === 'number' ? flow.statecode : undefined
        timestamps.push({
          kind: 'cloud-flow', id: asString(flow.workflowid) ?? '', name: asString(flow.name) ?? '',
          state: stateCode === undefined ? undefined : (FLOW_STATES[stateCode] ?? `State ${stateCode}`),
          managed: flow.ismanaged === true,
          publish: describePublish({ lastModified: asString(flow.modifiedon), modifiedSource: 'workflow.modifiedon' }),
        })
      }
      note('Cloud flows', 'ok', 'workflow.statecode and workflow.modifiedon. Cloud flows have no published time.', truncated)
    } catch (error) {
      note('Cloud flows', 'failed', failureDetail('Cloud flows', error))
    }
  })())

  // Copilot Studio agents.
  tasks.push((async () => {
    const { ids, truncated } = idsFor('bots')
    if (ids.length === 0) return
    try {
      const rows = await readByIds(reader, 'bots', 'botid', 'botid,name,schemaname,publishedon,modifiedon,statecode,ismanaged', ids)
      for (const bot of rows) {
        timestamps.push({
          kind: 'agent', id: asString(bot.botid) ?? '', name: asString(bot.name) ?? asString(bot.schemaname) ?? '',
          managed: bot.ismanaged === true,
          publish: describePublish({
            lastPublished: asString(bot.publishedon), lastModified: asString(bot.modifiedon),
            publishedSource: 'bot.publishedon', modifiedSource: 'bot.modifiedon',
          }),
        })
      }
      note('Copilot Studio agents', 'ok', 'bot.publishedon and bot.modifiedon.', truncated)
    } catch (error) {
      note('Copilot Studio agents', 'failed', failureDetail('Copilot Studio agents', error))
    }
  })())

  // Web resources: modified time only; content is never selected.
  tasks.push((async () => {
    const { ids, truncated } = idsFor('webresourceset')
    if (ids.length === 0) return
    try {
      const rows = await readByIds(reader, 'webresourceset', 'webresourceid', 'webresourceid,name,displayname,modifiedon,ismanaged', ids)
      for (const resource of rows) {
        timestamps.push({
          kind: 'web-resource', id: asString(resource.webresourceid) ?? '', name: asString(resource.displayname) ?? asString(resource.name) ?? '',
          managed: resource.ismanaged === true,
          publish: describePublish({ lastModified: asString(resource.modifiedon), modifiedSource: 'webresource.modifiedon' }),
        })
      }
      note('Web resources', 'ok', 'webresource.modifiedon (no published time is documented).', truncated)
    } catch (error) {
      note('Web resources', 'failed', failureDetail('Web resources', error))
    }
  })())

  // Environment variables: definitions, then values; secret values are never requested.
  tasks.push((async () => {
    const { ids, truncated } = idsFor('environmentvariabledefinitions')
    if (ids.length === 0) return
    try {
      const definitions = await readByIds(
        reader, 'environmentvariabledefinitions', 'environmentvariabledefinitionid',
        'environmentvariabledefinitionid,schemaname,displayname,type,modifiedon', ids,
      )
      const plain = definitions.filter((definition) => definition.type !== SECRET_TYPE_CODE)
      const secret = definitions.filter((definition) => definition.type === SECRET_TYPE_CODE)
      const defaults = new Map<string, string | undefined>()
      for (const batch of chunk(plain.map((definition) => String(definition.environmentvariabledefinitionid)), ID_BATCH)) {
        const json = await get<{ value?: DataverseRow[] }>(reader, url(reader.origin, 'environmentvariabledefinitions', {
          $select: 'environmentvariabledefinitionid,defaultvalue',
          $filter: batch.map((id) => `environmentvariabledefinitionid eq ${id}`).join(' or '),
        }))
        for (const entry of json.value ?? []) defaults.set(String(entry.environmentvariabledefinitionid), asString(entry.defaultvalue))
      }
      const values = new Map<string, string | undefined>()
      const hasValue = new Set<string>()
      const valueQuery = async (definitionIds: string[], withValue: boolean) => {
        for (const batch of chunk(definitionIds, ID_BATCH)) {
          const json = await get<{ value?: DataverseRow[] }>(reader, url(reader.origin, 'environmentvariablevalues', {
            $select: withValue ? 'environmentvariablevalueid,_environmentvariabledefinitionid_value,value' : 'environmentvariablevalueid,_environmentvariabledefinitionid_value',
            $filter: batch.map((id) => `_environmentvariabledefinitionid_value eq ${id}`).join(' or '),
          }))
          for (const entry of json.value ?? []) {
            const definitionId = String(entry._environmentvariabledefinitionid_value)
            hasValue.add(definitionId)
            if (withValue) values.set(definitionId, asString(entry.value))
          }
        }
      }
      await valueQuery(plain.map((definition) => String(definition.environmentvariabledefinitionid)), true)
      await valueQuery(secret.map((definition) => String(definition.environmentvariabledefinitionid)), false)

      for (const definition of definitions) {
        const id = String(definition.environmentvariabledefinitionid)
        const isSecret = definition.type === SECRET_TYPE_CODE
        const defaultValue = isSecret ? undefined : defaults.get(id)
        environmentVariables.push({
          schemaName: asString(definition.schemaname) ?? '',
          displayName: asString(definition.displayname),
          typeCode: typeof definition.type === 'number' ? definition.type : undefined,
          isSecret,
          hasDefaultValue: isSecret ? false : defaultValue !== undefined,
          defaultValue,
          hasCurrentValue: hasValue.has(id),
          currentValue: isSecret ? undefined : values.get(id),
          modifiedOn: asString(definition.modifiedon),
        })
      }
      note('Environment variables', 'ok', 'Definitions, defaults and current values. Secret variables: existence only, values are never requested.', truncated)
    } catch (error) {
      note('Environment variables', 'failed', failureDetail('Environment variables', error))
    }
  })())

  // Connection references: whether a connection is bound (the connection ID itself is not kept).
  tasks.push((async () => {
    const { ids, truncated } = idsFor('connectionreferences')
    if (ids.length === 0) return
    try {
      const rows = await readByIds(
        reader, 'connectionreferences', 'connectionreferenceid',
        'connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,connectionid,statecode,ismanaged', ids,
      )
      for (const reference of rows) {
        const connectorId = asString(reference.connectorid)
        const segment = connectorId?.split('/').filter(Boolean).pop()
        connectionReferences.push({
          logicalName: asString(reference.connectionreferencelogicalname) ?? '',
          displayName: asString(reference.connectionreferencedisplayname),
          connector: segment ? segment.replace(/^shared_/i, '') : undefined,
          connectorKind: 'unknown',
          hasConnection: Boolean(asString(reference.connectionid)),
          active: reference.statecode === undefined ? undefined : reference.statecode === 0,
          managed: reference.ismanaged === true,
          usedBy: [],
          sources: ['dataverse'],
        })
      }
      note('Connection references', 'ok', 'connectionreference.connectionid (presence only) and statecode.', truncated)
    } catch (error) {
      note('Connection references', 'failed', failureDetail('Connection references', error))
    }
  })())

  await Promise.all(tasks)

  const live: LiveMetadata = {
    readAt: new Date().toISOString(),
    solution: {
      solutionId: input.solutionId,
      uniqueName: solution.uniqueName,
      displayName: solution.displayName,
      description: solution.description,
      version: solution.version,
      isManaged: solution.isManaged,
      publisher: solution.publisher?.displayName ?? solution.publisher?.uniqueName,
      publisherPrefix: solution.publisher?.prefix,
      createdOn: solution.createdOn,
      modifiedOn: solution.modifiedOn,
      installedOn: solution.installedOn,
      isPatch: solution.isPatch,
      parentSolution: solution.parentSolution?.displayName ?? solution.parentSolution?.uniqueName,
      hasStagedUpgrade,
      patchCount,
    },
    componentCounts: [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    totalComponents,
    dependencies,
    timestamps: timestamps.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)),
    canvasApps: canvasApps.sort((a, b) => a.name.localeCompare(b.name)),
    sections: sections.map((section) => (section.name === 'Components' && componentsTruncated ? { ...section, truncated: true } : section)),
  }

  return {
    live,
    environmentVariables: environmentVariables.filter((variable) => variable.schemaName),
    connectionReferences: connectionReferences.filter((reference) => reference.logicalName),
    uniqueName: solution.uniqueName,
    isManaged: solution.isManaged,
  }
}
