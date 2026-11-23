import 'server-only'

import { z } from 'zod'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { GUID_RE, LOGICAL_NAME_RE, normalizeDataverseUrl } from '@/lib/validators'
import { resolveReadinessEnvironment } from './scope.server'
import { ReleaseQuerySchema, type PipelineEvidence, type ReleaseQuery } from './release-contracts'
import {
  parseReleaseResponse, readReleaseJson, ReleaseEvidenceError,
  releasePageIsPartial, releasePageSchema, releaseSignal,
} from './release-http.server'

const columnNames = [
  'DeploymentStageRunId', 'Name', 'ArtifactName', 'ArtifactVersion',
  'StartTime', 'EndTime', 'StageRunStatus', 'Operation', 'OperationStatus',
] as const
type ColumnName = typeof columnNames[number]
const metadataSchema = z.object({
  value: z.array(z.object({
    SchemaName: z.literal('DeploymentStageRun'),
    LogicalName: z.string().regex(LOGICAL_NAME_RE),
    EntitySetName: z.string().regex(LOGICAL_NAME_RE),
    Attributes: z.array(z.object({
      SchemaName: z.string().max(128),
      LogicalName: z.string().regex(LOGICAL_NAME_RE),
    })).max(30),
  })).max(1),
})
const textSchema = z.string().max(500).nullable()
const dateSchema = z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()).nullable()
const integerSchema = z.number().int().nullable()
const stageStatuses: Record<number, string> = {
  200000000: 'Not started', 200000001: 'Started', 200000002: 'Succeeded', 200000003: 'Failed',
}
const operationStatuses: Record<number, string> = { ...stageStatuses, 200000004: 'Pending' }
const operations: Record<number, string> = {
  200000200: 'None', 200000201: 'Validate', 200000202: 'Deploy',
}

function enumLabel(value: number | null, labels: Record<number, string>): string {
  return value === null ? 'Unknown' : labels[value] ?? `Unknown (${value})`
}

export async function getPipelineEvidence(input: ReleaseQuery, requestSignal?: AbortSignal): Promise<PipelineEvidence> {
  const query = parseReleaseResponse(ReleaseQuerySchema, input)
  const signal = releaseSignal(requestSignal)
  const environment = await resolveReadinessEnvironment(query.environmentId, query.tenant, signal)
  const base = { environmentId: environment.id, retrievedAt: new Date().toISOString() }
  const unsupported = (): PipelineEvidence => ({
    ...base, status: 'unsupported', rows: [],
    notice: 'Pipeline history is unavailable in this environment. Select the custom pipeline host, or open Power Apps > Solutions > Pipelines > Manage pipelines. Platform-host history may require the native experience.',
  })
  if (!environment.instanceUrl) return unsupported()
  const origin = normalizeDataverseUrl(environment.instanceUrl)
  if (!origin) throw new ReleaseEvidenceError(502, 'The authorized environment has an invalid Dataverse address.')
  const token = await getDataverseTokenForUser(origin)
  const api = `${origin}/api/data/v9.2/`

  // Learn documents schema names, not publisher-prefixed entity sets. Resolve
  // the fixed table and fixed projection from metadata before querying data.
  const metadataUrl = new URL(`${api}EntityDefinitions`)
  metadataUrl.searchParams.set('$select', 'SchemaName,LogicalName,EntitySetName')
  metadataUrl.searchParams.set('$filter', "SchemaName eq 'DeploymentStageRun'")
  metadataUrl.searchParams.set('$expand', `Attributes($select=SchemaName,LogicalName;$filter=${columnNames.map(name => `SchemaName eq '${name}'`).join(' or ')})`)
  const metadata = parseReleaseResponse(metadataSchema, await readReleaseJson(metadataUrl.href, token, signal))
  const table = metadata.value[0]
  if (!table) return unsupported()
  const columns = new Map<ColumnName, string>()
  for (const name of columnNames) {
    const matches = table.Attributes.filter(attribute => attribute.SchemaName === name)
    if (matches.length !== 1) return unsupported()
    columns.set(name, matches[0].LogicalName)
  }
  if (new Set(columns.values()).size !== columnNames.length) return unsupported()
  const column = (name: ColumnName): string => {
    const logicalName = columns.get(name)
    if (!logicalName) throw new ReleaseEvidenceError(502, 'Pipeline metadata is incomplete.')
    return logicalName
  }
  const url = new URL(`${api}${table.EntitySetName}`)
  url.searchParams.set('$select', [...columns.values()].join(','))
  url.searchParams.set('$orderby', `${column('StartTime')} desc,${column('DeploymentStageRunId')} asc`)
  const page = parseReleaseResponse(releasePageSchema, await readReleaseJson(url.href, token, signal))
  const partial = releasePageIsPartial(page, url.href)
  const rows = page.value.slice(0, 100).map(value => {
    const row = parseReleaseResponse(z.record(z.string(), z.unknown()), value)
    const field = (name: ColumnName) => row[column(name)] ?? null
    return {
      id: parseReleaseResponse(z.string().regex(GUID_RE), field('DeploymentStageRunId')),
      name: parseReleaseResponse(textSchema, field('Name')) ?? 'Unnamed stage run',
      artifactName: parseReleaseResponse(textSchema, field('ArtifactName')),
      artifactVersion: parseReleaseResponse(textSchema, field('ArtifactVersion')),
      startedAt: parseReleaseResponse(dateSchema, field('StartTime')),
      endedAt: parseReleaseResponse(dateSchema, field('EndTime')),
      stageStatus: enumLabel(parseReleaseResponse(integerSchema, field('StageRunStatus')), stageStatuses),
      operation: enumLabel(parseReleaseResponse(integerSchema, field('Operation')), operations),
      operationStatus: enumLabel(parseReleaseResponse(integerSchema, field('OperationStatus')), operationStatuses),
    }
  })
  if (new Set(rows.map(row => row.id.toLowerCase())).size !== rows.length) {
    throw new ReleaseEvidenceError(502, 'Pipeline history contained duplicate stage runs.')
  }
  return {
    ...base, retrievedAt: new Date().toISOString(), status: partial ? 'partial' : 'available', rows,
    notice: `${partial ? 'Partial history: only the first bounded page is shown. ' : ''}Caller-visible history from the selected pipeline host, not tenant-wide release coverage. Stage and operation status are independent; active/inactive record status is not deployment success. Initiating user and deployment identity are not inferred.`,
  }
}
