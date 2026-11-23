import 'server-only'

import { z } from 'zod'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import { escapeODataLiteral, normalizeDataverseUrl } from '@/lib/validators'
import {
  ReadinessGuidSchema, type ComponentEvidence, type ConnectionEvidence, type DependencyEvidence,
  type Evidence, type ImportHistoryEvidence, type SolutionListResponse, type SolutionSummary,
  type VariableEvidence, type WorkflowEvidence,
} from './contracts'
import { authorizeReadinessTenant, resolveReadinessEnvironment } from './scope.server'
import { ReadinessProviderError, readReadinessCollection, readinessSignal } from './transport.server'

const NameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,255}$/)
const LabelSchema = z.string().min(1).max(500)
const SolutionRowSchema = z.object({
  solutionid: ReadinessGuidSchema, uniquename: NameSchema, friendlyname: LabelSchema,
  version: z.string().min(1).max(100), ismanaged: z.boolean(),
})
const ComponentRowSchema = z.object({
  objectid: ReadinessGuidSchema, componenttype: z.number().int().nonnegative(),
  _solutionid_value: ReadinessGuidSchema,
})
const ConnectionRowSchema = z.object({
  connectionreferenceid: ReadinessGuidSchema, connectionreferencelogicalname: NameSchema,
  connectionreferencedisplayname: LabelSchema,
  connectorid: z.string().max(2048).nullable(),
  connectionid: z.string().max(2048).nullable(),
  statecode: z.union([z.literal(0), z.literal(1)]),
})
const VariableRowSchema = z.object({
  environmentvariabledefinitionid: ReadinessGuidSchema, schemaname: NameSchema,
  displayname: LabelSchema, type: z.number().int(),
})
const VariableIdSchema = z.object({ environmentvariabledefinitionid: ReadinessGuidSchema })
const ValueMetadataSchema = z.object({
  environmentvariablevalueid: ReadinessGuidSchema,
  _environmentvariabledefinitionid_value: ReadinessGuidSchema,
})
const WorkflowRowSchema = z.object({
  workflowid: ReadinessGuidSchema, name: LabelSchema, category: z.number().int(),
  clientdata: z.string().max(512_000).nullable(),
})
const DependencyRowSchema = z.object({
  requiredcomponentobjectid: ReadinessGuidSchema,
  dependentcomponentobjectid: ReadinessGuidSchema,
  requiredcomponenttype: z.number().int().nonnegative(),
})
const HistoryRowSchema = z.object({
  msdyn_solutionhistoryid: ReadinessGuidSchema, msdyn_solutionid: ReadinessGuidSchema,
  msdyn_solutionversion: z.string().max(100).nullable(),
  msdyn_starttime: z.string().datetime({ offset: true }),
  msdyn_status: z.number().int(), msdyn_result: z.boolean().nullable(),
  msdyn_operation: z.literal(0),
})

function mapEvidence<T, U>(evidence: Evidence<T>, map: (row: T) => U): Evidence<U> {
  return { state: evidence.state, items: evidence.items.map(map) }
}

function solutionSummary(row: z.infer<typeof SolutionRowSchema>): SolutionSummary {
  return {
    id: row.solutionid, uniqueName: row.uniquename, displayName: row.friendlyname,
    version: row.version, isManaged: row.ismanaged,
  }
}

function validateIds(ids: string[]): string[] {
  if (!ids.every(id => ReadinessGuidSchema.safeParse(id).success)) {
    throw new TenantAccessError('Invalid component identifier.', 400)
  }
  return [...new Set(ids.map(id => id.toLowerCase()))]
}

function validateNames(names: string[]): string[] {
  if (!names.every(name => NameSchema.safeParse(name).success)) {
    throw new ReadinessProviderError('unavailable')
  }
  return [...new Set(names)]
}

function componentMatches(value: string, expected: string[]): boolean {
  return expected.some(id => id.toLowerCase() === value.toLowerCase())
}

function parseWorkflow(row: z.infer<typeof WorkflowRowSchema>): WorkflowEvidence {
  const result: WorkflowEvidence = {
    id: row.workflowid, displayName: row.name, connectionReferenceNames: [], parsed: false,
  }
  // Only documented solution cloud-flow clientdata is understood. Classic and
  // desktop workflow definitions are not silently declared dependency-free.
  if (row.category !== 5 || !row.clientdata) return result
  let data: unknown
  try {
    data = JSON.parse(row.clientdata)
  } catch {
    return result
  }
  const parsed = z.object({
    properties: z.object({
      connectionReferences: z.record(z.string(), z.object({
        connection: z.object({ connectionReferenceLogicalName: NameSchema.optional() }).optional(),
        connectionReferenceLogicalName: NameSchema.optional(),
      })),
    }),
  }).safeParse(data)
  if (!parsed.success) return result
  const refs = Object.values(parsed.data.properties.connectionReferences)
  if (refs.length > 200) return result
  const names: string[] = []
  for (const ref of refs) {
    const name = ref.connection?.connectionReferenceLogicalName ?? ref.connectionReferenceLogicalName
    // Embedded connections without a solution reference cannot be correlated.
    if (!name) return result
    names.push(name)
  }
  return { ...result, connectionReferenceNames: [...new Set(names)].sort(), parsed: true }
}

export async function createReadinessDataverseReader(
  environmentId: string, requestedTenantId?: string, signal?: AbortSignal,
) {
  const context = await authorizeReadinessTenant(requestedTenantId)
  const environment = await resolveReadinessEnvironment(environmentId, context.tenantId, signal)
  const normalizedUrl = environment.instanceUrl && normalizeDataverseUrl(environment.instanceUrl)
  if (!normalizedUrl) throw new ReadinessProviderError('unsupported', 409)
  const base: string = normalizedUrl
  const boundedSignal = readinessSignal(signal)

  async function read<T>(
    path: string, schema: z.ZodType<T>, params: Record<string, string>, maxRows = 1_000,
  ): Promise<Evidence<T>> {
    const url = new URL(`${base}/api/data/v9.2/${path}`)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    return readReadinessCollection(url, schema, async () => {
      const current = await authorizeReadinessTenant(context.tenantId)
      if (current.userId !== context.userId) throw new TenantAccessError('Readiness caller changed.', 403)
      return getUserDataverseToken(base)
    }, boundedSignal, { maxRows })
  }

  async function readBatches<T>(
    keys: string[], field: string, quoted: boolean, path: string, schema: z.ZodType<T>,
    select: string, identify: (row: T) => string, limit = 200,
  ): Promise<Evidence<T>> {
    const items: T[] = []
    let state: Evidence<T>['state'] = keys.length > limit ? 'partial' : 'complete'
    const bounded = keys.slice(0, limit)
    for (let offset = 0; offset < bounded.length; offset += 20) {
      const batch = bounded.slice(offset, offset + 20)
      const filter = batch.map(key => `${field} eq ${quoted ? `'${escapeODataLiteral(key)}'` : key}`).join(' or ')
      const result = await read(path, schema, { '$select': select, '$filter': filter }, 500)
      if (result.state !== 'complete') state = 'partial'
      for (const row of result.items) {
        if (!componentMatches(identify(row), batch)) throw new ReadinessProviderError('unavailable')
        items.push(row)
      }
    }
    return { items, state }
  }

  async function solutions(filter?: { id: string } | { uniqueName: string }): Promise<Evidence<SolutionSummary>> {
    const params: Record<string, string> = {
      '$select': 'solutionid,uniquename,friendlyname,version,ismanaged',
      '$orderby': 'uniquename asc',
      '$filter': "isvisible eq true and uniquename ne 'Default' and uniquename ne 'Active'",
    }
    if (filter && 'id' in filter) {
      if (!ReadinessGuidSchema.safeParse(filter.id).success) throw new TenantAccessError('Invalid solution identifier.', 400)
      params.$filter = `(${params.$filter}) and solutionid eq ${filter.id}`
    } else if (filter) {
      validateNames([filter.uniqueName])
      params.$filter = `(${params.$filter}) and uniquename eq '${escapeODataLiteral(filter.uniqueName)}'`
    }
    const result = await read('solutions', SolutionRowSchema, params)
    const mapped = mapEvidence(result, solutionSummary)
    if (filter && mapped.items.some(item => 'id' in filter
      ? item.id.toLowerCase() !== filter.id.toLowerCase() : item.uniqueName !== filter.uniqueName)) {
      throw new ReadinessProviderError('unavailable')
    }
    if (new Set(mapped.items.map(item => item.id.toLowerCase())).size !== mapped.items.length) {
      throw new ReadinessProviderError('unavailable')
    }
    return mapped
  }

  async function components(solutionId: string): Promise<Evidence<ComponentEvidence>> {
    validateIds([solutionId])
    const result = await read('solutioncomponents', ComponentRowSchema, {
      '$select': 'objectid,componenttype,_solutionid_value',
      '$filter': `_solutionid_value eq ${solutionId}`,
    })
    if (result.items.some(row => row._solutionid_value.toLowerCase() !== solutionId.toLowerCase())) {
      throw new ReadinessProviderError('unavailable')
    }
    return mapEvidence(result, row => ({ id: row.objectid, type: row.componenttype }))
  }

  async function missingDependencies(uniqueName: string): Promise<Evidence<DependencyEvidence>> {
    validateNames([uniqueName])
    const result = await read('RetrieveMissingDependencies(SolutionUniqueName=@name)', DependencyRowSchema, {
      '@name': `'${escapeODataLiteral(uniqueName)}'`,
    })
    return mapEvidence(result, row => ({
      requiredId: row.requiredcomponentobjectid,
      dependentId: row.dependentcomponentobjectid,
      requiredType: row.requiredcomponenttype,
    }))
  }

  async function connections(selection: { ids: string[] } | { names: string[] }): Promise<Evidence<ConnectionEvidence>> {
    const byId = 'ids' in selection
    const keys = byId ? validateIds(selection.ids) : validateNames(selection.names)
    const result = await readBatches(
      keys, byId ? 'connectionreferenceid' : 'connectionreferencelogicalname', !byId,
      'connectionreferences', ConnectionRowSchema,
      'connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,connectionid,statecode',
      row => byId ? row.connectionreferenceid : row.connectionreferencelogicalname,
    )
    return mapEvidence(result, row => ({
      id: row.connectionreferenceid, logicalName: row.connectionreferencelogicalname,
      displayName: row.connectionreferencedisplayname, connectorId: row.connectorid,
      hasConnection: Boolean(row.connectionid),
      isActive: row.statecode === 0,
    }))
  }

  async function variables(selection: { ids: string[] } | { names: string[] }): Promise<Evidence<VariableEvidence>> {
    const byId = 'ids' in selection
    const keys = byId ? validateIds(selection.ids) : validateNames(selection.names)
    const definitions = await readBatches(
      keys, byId ? 'environmentvariabledefinitionid' : 'schemaname', !byId,
      'environmentvariabledefinitions', VariableRowSchema,
      'environmentvariabledefinitionid,schemaname,displayname,type',
      row => byId ? row.environmentvariabledefinitionid : row.schemaname,
    )
    const items: VariableEvidence[] = []
    let state = definitions.state
    for (let offset = 0; offset < definitions.items.length; offset += 20) {
      const batch = definitions.items.slice(offset, offset + 20)
      const ids = batch.map(row => row.environmentvariabledefinitionid)
      const filter = ids.map(id => `environmentvariabledefinitionid eq ${id}`).join(' or ')
      // Filter for presence at the provider; never select default/current values.
      // Secret defaults are not inspected, and no secret-resolution API is called.
      const defaults = await read('environmentvariabledefinitions', VariableIdSchema, {
        '$select': 'environmentvariabledefinitionid',
        '$filter': `(${filter}) and type ne 100000005 and defaultvalue ne null and defaultvalue ne ''`,
      }, 200)
      const valueFilters = batch.map(row => {
        const reference = `_environmentvariabledefinitionid_value eq ${row.environmentvariabledefinitionid}`
        return row.type === 100000005 ? `(${reference})` : `(${reference} and value ne null and value ne '')`
      })
      const values = await read('environmentvariablevalues', ValueMetadataSchema, {
        '$select': 'environmentvariablevalueid,_environmentvariabledefinitionid_value',
        '$filter': `(${valueFilters.join(' or ')}) and statecode eq 0`,
      }, 500)
      if (defaults.state !== 'complete' || values.state !== 'complete') state = 'partial'
      if (
        defaults.items.some(row => !componentMatches(row.environmentvariabledefinitionid, ids)) ||
        values.items.some(row => !componentMatches(row._environmentvariabledefinitionid_value, ids))
      ) throw new ReadinessProviderError('unavailable')
      for (const row of batch) {
        items.push({
          id: row.environmentvariabledefinitionid, schemaName: row.schemaname,
          displayName: row.displayname, type: row.type,
          hasDefault: row.type === 100000005 || defaults.state !== 'complete' ? null
            : defaults.items.some(item => item.environmentvariabledefinitionid.toLowerCase() === row.environmentvariabledefinitionid.toLowerCase()),
          hasCurrent: values.state !== 'complete' ? null
            : values.items.some(item => item._environmentvariabledefinitionid_value.toLowerCase() === row.environmentvariabledefinitionid.toLowerCase()),
        })
      }
    }
    return { items, state }
  }

  async function workflows(ids: string[]): Promise<Evidence<WorkflowEvidence>> {
    const result = await readBatches(
      validateIds(ids), 'workflowid', false, 'workflows', WorkflowRowSchema,
      'workflowid,name,category,clientdata', row => row.workflowid, 50,
    )
    return mapEvidence(result, parseWorkflow)
  }

  async function history(solutionId: string): Promise<Evidence<ImportHistoryEvidence>> {
    validateIds([solutionId])
    const result = await read('msdyn_solutionhistories', HistoryRowSchema, {
      '$select': 'msdyn_solutionhistoryid,msdyn_solutionid,msdyn_solutionversion,msdyn_starttime,msdyn_status,msdyn_result,msdyn_operation',
      '$filter': `msdyn_solutionid eq '${solutionId}' and msdyn_operation eq 0`,
      '$orderby': 'msdyn_starttime desc',
    }, 50)
    if (result.items.some(row => row.msdyn_solutionid.toLowerCase() !== solutionId.toLowerCase())) {
      throw new ReadinessProviderError('unavailable')
    }
    return mapEvidence(result, row => ({
      id: row.msdyn_solutionhistoryid, version: row.msdyn_solutionversion, startedAt: new Date(row.msdyn_starttime).toISOString(),
      status: row.msdyn_status === 0 ? 'started' : row.msdyn_status === 1 ? 'completed'
        : row.msdyn_status === 2 ? 'queued' : 'unknown',
      result: row.msdyn_status !== 1 || row.msdyn_result === null ? 'unknown'
        : row.msdyn_result ? 'success' : 'failure',
    }))
  }

  return { environment, solutions, components, missingDependencies, connections, variables, workflows, history }
}

export async function listReadinessSolutions(
  environmentId: string, requestedTenantId?: string, signal?: AbortSignal,
): Promise<SolutionListResponse> {
  const reader = await createReadinessDataverseReader(environmentId, requestedTenantId, signal)
  const result = await reader.solutions()
  return { solutions: result.items, complete: result.state === 'complete' }
}
