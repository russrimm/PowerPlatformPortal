import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { dataverseRequest } from '@/lib/upstream/dataverseRequest'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const QuerySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
})

type CollectionResponse<T> = { value?: T[] }

type EntityDefinition = {
  LogicalName?: string
  SchemaName?: string
  TableType?: string
  IsCustomEntity?: boolean
  IsActivity?: boolean
  IsManaged?: { Value?: boolean } | boolean
  IsAuditEnabled?: { Value?: boolean } | boolean
  OwnershipType?: string
  DisplayName?: { UserLocalizedLabel?: { Label?: string }; LocalizedLabels?: Array<{ Label?: string }> }
}

type Solution = {
  friendlyname?: string
  uniquename?: string
  version?: string
  ismanaged?: boolean
  enabledforsourcecontrolintegration?: boolean
  sourcecontrolsyncstatus?: number
  modifiedon?: string
}

type SystemUser = {
  systemuserid?: string
  fullname?: string
  isdisabled?: boolean
  accessmode?: number
  applicationid?: string
  azureactivedirectoryobjectid?: string
}

type Team = {
  teamid?: string
  name?: string
  teamtype?: number
  azureactivedirectoryobjectid?: string
}

type ConnectionReference = {
  connectionreferenceid?: string
  connectionreferencelogicalname?: string
  connectionreferencedisplayname?: string
  connectorid?: string
  statecode?: number
}

type AsyncOperation = {
  asyncoperationid?: string
  name?: string
  statecode?: number
  statuscode?: number
  operationtype?: number
  createdon?: string
  completedon?: string
}

type SnapshotIssue = {
  severity: 'critical' | 'warning' | 'info'
  title: string
  detail: string
}

function toRootUrl(instanceUrl: string): string {
  const parsed = new URL(instanceUrl)
  return `${parsed.protocol}//${parsed.host}`
}

function toBaseUrl(instanceUrl: string): string {
  return `${toRootUrl(instanceUrl)}/api/data/v9.2`
}

function boolValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (value && typeof value === 'object' && 'Value' in value) {
    return Boolean((value as { Value?: unknown }).Value)
  }
  return false
}

function displayName(entity: EntityDefinition): string {
  return entity.DisplayName?.UserLocalizedLabel?.Label
    || entity.DisplayName?.LocalizedLabels?.find((label) => label.Label)?.Label
    || entity.LogicalName
    || 'Unknown table'
}

async function readDataverse<T>(url: string, token: string) {
  return dataverseRequest<T>(url, {
    token,
    headers: {
      Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue",odata.maxpagesize=500',
    },
  })
}

function buildIssues(input: {
  organization: Record<string, unknown>
  tables: EntityDefinition[]
  solutions: Solution[]
  users: SystemUser[]
  connectionReferences: ConnectionReference[]
  asyncOperations: AsyncOperation[]
}): SnapshotIssue[] {
  const issues: SnapshotIssue[] = []
  const auditEnabled = input.organization.isauditenabled === true
  const retention = Number(input.organization.auditretentionperiodv2 ?? 0)
  const customTablesWithoutAudit = input.tables.filter((table) => table.IsCustomEntity && !boolValue(table.IsAuditEnabled))
  const inactiveConnectionRefs = input.connectionReferences.filter((ref) => ref.statecode !== undefined && ref.statecode !== 0)
  const failedOperations = input.asyncOperations.filter((operation) => operation.statecode === 3 && operation.statuscode !== 30)
  const unmanagedSolutions = input.solutions.filter((solution) => solution.ismanaged === false)
  const disabledUsers = input.users.filter((user) => user.isdisabled)

  if (!auditEnabled) {
    issues.push({
      severity: 'critical',
      title: 'Organization auditing is disabled',
      detail: 'Enable organization auditing before relying on audit history, user access auditing, or compliance investigations.',
    })
  }

  if (auditEnabled && retention > 0 && retention < 90) {
    issues.push({
      severity: 'warning',
      title: 'Audit retention is short',
      detail: `Current retention is ${retention} days. Consider aligning it with your investigation and compliance requirements.`,
    })
  }

  if (customTablesWithoutAudit.length > 0) {
    issues.push({
      severity: 'warning',
      title: 'Custom tables without auditing',
      detail: `${customTablesWithoutAudit.length} custom table(s) do not have table-level auditing enabled.`,
    })
  }

  if (inactiveConnectionRefs.length > 0) {
    issues.push({
      severity: 'warning',
      title: 'Inactive connection references',
      detail: `${inactiveConnectionRefs.length} connection reference(s) are not active and may affect apps, flows, or solution import readiness.`,
    })
  }

  if (failedOperations.length > 0) {
    issues.push({
      severity: 'warning',
      title: 'Recent background operation failures',
      detail: `${failedOperations.length} recent async operation(s) ended outside the expected completed status.`,
    })
  }

  if (unmanagedSolutions.length > 0) {
    issues.push({
      severity: 'info',
      title: 'Unmanaged solutions present',
      detail: `${unmanagedSolutions.length} unmanaged solution(s) are visible. This is normal for development environments but worth reviewing in production.`,
    })
  }

  if (disabledUsers.length > 0) {
    issues.push({
      severity: 'info',
      title: 'Disabled Dataverse users found',
      detail: `${disabledUsers.length} disabled user(s) are present in the sampled system user list.`,
    })
  }

  if (issues.length === 0) {
    issues.push({
      severity: 'info',
      title: 'No immediate admin issues detected',
      detail: 'The sampled metadata, audit, solution, user, team, and connection reference signals did not produce warnings.',
    })
  }

  return issues
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const parsed = QuerySchema.safeParse({ instanceUrl: new URL(request.url).searchParams.get('instanceUrl') })
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid query', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl } = parsed.data

  try {
    return await buildSnapshotResponse(instanceUrl)
  } catch (err) {
    return toClientError(err, { fallback: "Failed to build Dataverse admin snapshot", status: 500 })
  }
}

async function buildSnapshotResponse(instanceUrl: string) {
  const token = await getDataverseTokenForUser(toRootUrl(instanceUrl))
  if (!token) return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })

  const baseUrl = toBaseUrl(instanceUrl)
  const urls = {
    whoami: `${baseUrl}/WhoAmI`,
    organization: `${baseUrl}/organizations?$select=organizationid,name,versionnumber,isauditenabled,auditretentionperiodv2,isuseraccessauditenabled,useraccessauditinginterval,languagecode`,
    // EntityDefinitions (metadata) queries don't support $top/paging — the Web API always
    // returns every matching definition in a single response. See:
    // https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-metadata-web-api
    tables: `${baseUrl}/EntityDefinitions?$select=LogicalName,SchemaName,DisplayName,IsCustomEntity,IsManaged,IsActivity,TableType,OwnershipType,IsAuditEnabled`,
    solutions: `${baseUrl}/solutions?$select=friendlyname,uniquename,version,ismanaged,isvisible,enabledforsourcecontrolintegration,sourcecontrolsyncstatus,modifiedon&$filter=(solutiontype ne 2) and (isvisible eq true)&$orderby=friendlyname asc&$top=200`,
    users: `${baseUrl}/systemusers?$select=systemuserid,fullname,isdisabled,accessmode,applicationid,azureactivedirectoryobjectid&$top=500`,
    teams: `${baseUrl}/teams?$select=teamid,name,teamtype,azureactivedirectoryobjectid&$top=250`,
    businessUnits: `${baseUrl}/businessunits?$select=businessunitid,name,parentbusinessunitid&$top=100`,
    connectionReferences: `${baseUrl}/connectionreferences?$select=connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,statecode&$top=500`,
    asyncOperations: `${baseUrl}/asyncoperations?$select=asyncoperationid,name,statecode,statuscode,operationtype,createdon,completedon&$orderby=createdon desc&$top=100`,
  }

  const [whoami, organization, tables, solutions, users, teams, businessUnits, connectionReferences, asyncOperations] = await Promise.all([
    readDataverse<Record<string, unknown>>(urls.whoami, token),
    readDataverse<CollectionResponse<Record<string, unknown>>>(urls.organization, token),
    readDataverse<CollectionResponse<EntityDefinition>>(urls.tables, token),
    readDataverse<CollectionResponse<Solution>>(urls.solutions, token),
    readDataverse<CollectionResponse<SystemUser>>(urls.users, token),
    readDataverse<CollectionResponse<Team>>(urls.teams, token),
    readDataverse<CollectionResponse<Record<string, unknown>>>(urls.businessUnits, token),
    readDataverse<CollectionResponse<ConnectionReference>>(urls.connectionReferences, token),
    readDataverse<CollectionResponse<AsyncOperation>>(urls.asyncOperations, token),
  ])

  const failed = { whoami, organization, tables, solutions, users, teams, businessUnits, connectionReferences, asyncOperations }
  const errors = Object.entries(failed)
    .filter(([, result]) => !result.ok)
    .map(([name, result]) => ({ name, status: result.status, message: result.error?.message, hint: result.error?.hint }))

  const organizationRow = organization.ok ? organization.data?.value?.[0] ?? {} : {}
  const tableRows = tables.ok ? tables.data?.value ?? [] : []
  const solutionRows = solutions.ok ? solutions.data?.value ?? [] : []
  const userRows = users.ok ? users.data?.value ?? [] : []
  const teamRows = teams.ok ? teams.data?.value ?? [] : []
  const businessUnitRows = businessUnits.ok ? businessUnits.data?.value ?? [] : []
  const connectionReferenceRows = connectionReferences.ok ? connectionReferences.data?.value ?? [] : []
  const asyncOperationRows = asyncOperations.ok ? asyncOperations.data?.value ?? [] : []

  const customTables = tableRows.filter((table) => table.IsCustomEntity)
  const unmanagedTables = tableRows.filter((table) => !boolValue(table.IsManaged))
  const auditedTables = tableRows.filter((table) => boolValue(table.IsAuditEnabled))
  const elasticTables = tableRows.filter((table) => String(table.TableType ?? '').toLowerCase() === 'elastic')
  const aadTeams = teamRows.filter((team) => team.azureactivedirectoryobjectid)
  const applicationUsers = userRows.filter((user) => user.applicationid)
  const inactiveConnectionRefs = connectionReferenceRows.filter((ref) => ref.statecode !== undefined && ref.statecode !== 0)

  return NextResponse.json({
    success: errors.length === 0,
    partial: errors.length > 0,
    instanceUrl,
    collectedAt: new Date().toISOString(),
    errors,
    whoami: whoami.ok ? whoami.data : null,
    organization: organizationRow,
    summary: {
      tables: tableRows.length,
      customTables: customTables.length,
      unmanagedTables: unmanagedTables.length,
      auditedTables: auditedTables.length,
      elasticTables: elasticTables.length,
      solutions: solutionRows.length,
      unmanagedSolutions: solutionRows.filter((solution) => solution.ismanaged === false).length,
      users: userRows.length,
      disabledUsers: userRows.filter((user) => user.isdisabled).length,
      applicationUsers: applicationUsers.length,
      teams: teamRows.length,
      aadTeams: aadTeams.length,
      businessUnits: businessUnitRows.length,
      connectionReferences: connectionReferenceRows.length,
      inactiveConnectionReferences: inactiveConnectionRefs.length,
      recentAsyncOperations: asyncOperationRows.length,
      recentAsyncFailures: asyncOperationRows.filter((operation) => operation.statecode === 3 && operation.statuscode !== 30).length,
    },
    issues: buildIssues({
      organization: organizationRow,
      tables: tableRows,
      solutions: solutionRows,
      users: userRows,
      connectionReferences: connectionReferenceRows,
      asyncOperations: asyncOperationRows,
    }),
    samples: {
      customTables: customTables.slice(0, 12).map((table) => ({
        logicalName: table.LogicalName,
        displayName: displayName(table),
        audited: boolValue(table.IsAuditEnabled),
        managed: boolValue(table.IsManaged),
        tableType: table.TableType ?? 'Standard',
        ownershipType: table.OwnershipType ?? null,
      })),
      solutions: solutionRows.slice(0, 12).map((solution) => ({
        name: solution.friendlyname ?? solution.uniquename,
        uniqueName: solution.uniquename,
        version: solution.version,
        managed: solution.ismanaged,
        sourceControlEnabled: solution.enabledforsourcecontrolintegration,
        sourceControlSyncStatus: solution.sourcecontrolsyncstatus,
        modifiedOn: solution.modifiedon,
      })),
      connectionReferences: connectionReferenceRows.slice(0, 12).map((ref) => ({
        name: ref.connectionreferencedisplayname ?? ref.connectionreferencelogicalname,
        logicalName: ref.connectionreferencelogicalname,
        connectorId: ref.connectorid,
        stateCode: ref.statecode,
      })),
      recentOperations: asyncOperationRows.slice(0, 12).map((operation) => ({
        name: operation.name,
        stateCode: operation.statecode,
        statusCode: operation.statuscode,
        operationType: operation.operationtype,
        createdOn: operation.createdon,
        completedOn: operation.completedon,
      })),
    },
  })
}