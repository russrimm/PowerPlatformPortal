import { z } from 'zod'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const COLUMN_CREATE_OPERATION = 'DataverseColumnCreate'
const COLUMN_UPDATE_OPERATION = 'DataverseColumnUpdate'
const COLUMN_UPSTREAM = 'Dataverse /api/data/v9.2/EntityDefinitions({table})/Attributes'

const RequiredLevelSchema = z.enum(['None', 'SystemRequired', 'ApplicationRequired', 'Recommended'])

const MultiTableLookupCreateSchema = z.object({
  schemaName: z.string().trim().min(1).max(120),
  displayName: z.string().trim().min(1).max(200),
  targets: z.array(z.string().trim().min(1).max(120)).min(1),
  description: z.string().trim().min(1).max(4000).optional(),
  requiredLevel: RequiredLevelSchema.optional(),
})

const MultiTableLookupUpdateSchema = z
  .object({
    displayName: z.string().trim().min(1).max(200).optional(),
    targets: z.array(z.string().trim().min(1).max(120)).min(1).optional(),
    description: z.string().trim().min(1).max(4000).optional(),
    requiredLevel: RequiredLevelSchema.optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, { message: 'Provide at least one field to update.' })

const CreateBodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  tableLogicalName: z.string().trim().min(1).max(120),
  data: z.unknown().optional(),
  multiTableLookup: MultiTableLookupCreateSchema.optional(),
  publish: z.boolean().optional(),
  languageCode: z.number().int().min(1).max(9999).optional(),
})

const UpdateBodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  tableLogicalName: z.string().trim().min(1).max(120),
  columnLogicalName: z.string().trim().min(1).max(120),
  data: z.unknown().optional(),
  multiTableLookup: MultiTableLookupUpdateSchema.optional(),
  publish: z.boolean().optional(),
  languageCode: z.number().int().min(1).max(9999).optional(),
})

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function toDataverseApiBaseUrl(instanceUrl: string) {
  return `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2`
}

function escapeODataStringLiteral(value: string) {
  return value.replace(/'/g, "''")
}

function buildLocalizedLabel(text: string, languageCode: number) {
  return {
    LocalizedLabels: [{ Label: text, LanguageCode: languageCode }],
    UserLocalizedLabel: { Label: text, LanguageCode: languageCode },
  }
}

function buildMultiTableLookupCreatePayload(config: z.infer<typeof MultiTableLookupCreateSchema>, languageCode: number) {
  const payload: Record<string, unknown> = {
    '@odata.type': 'Microsoft.Dynamics.CRM.MultiTargetLookupAttributeMetadata',
    SchemaName: config.schemaName,
    DisplayName: buildLocalizedLabel(config.displayName, languageCode),
    Targets: config.targets,
  }

  if (config.description) {
    payload.Description = buildLocalizedLabel(config.description, languageCode)
  }

  if (config.requiredLevel) {
    payload.RequiredLevel = { Value: config.requiredLevel }
  }

  return payload
}

function buildMultiTableLookupUpdatePayload(config: z.infer<typeof MultiTableLookupUpdateSchema>, languageCode: number) {
  const payload: Record<string, unknown> = {}

  if (config.displayName) {
    payload.DisplayName = buildLocalizedLabel(config.displayName, languageCode)
  }

  if (config.description) {
    payload.Description = buildLocalizedLabel(config.description, languageCode)
  }

  if (config.targets) {
    payload.Targets = config.targets
  }

  if (config.requiredLevel) {
    payload.RequiredLevel = { Value: config.requiredLevel }
  }

  return payload
}

async function publishTableCustomizations(instanceUrl: string, logicalName: string) {
  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) return { ok: false as const, status: 401 as const, error: 'Failed to acquire Dataverse token' }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const url = `${baseUrl}/PublishXml`
  const parameterXml = `<importexportxml><entities><entity>${logicalName}</entity></entities></importexportxml>`

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ParameterXml: parameterXml }),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    return {
      ok: false as const,
      status: response.status as number,
      error: text || 'Failed to publish customizations',
    }
  }

  return { ok: true as const, status: 200 as const }
}

export async function POST(request: Request) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = CreateBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid body', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, tableLogicalName, data, publish, multiTableLookup, languageCode } = parsed.data
  const effectiveLanguageCode = languageCode ?? 1033
  const hasData = data !== undefined
  const hasMultiTableLookup = multiTableLookup !== undefined

  if (hasData && hasMultiTableLookup) {
    return Response.json({ error: 'Invalid body', details: { data: ['Provide either data or multiTableLookup, not both'] } }, { status: 400 })
  }

  let payload: Record<string, unknown> | null = null
  if (hasMultiTableLookup) {
    payload = buildMultiTableLookupCreatePayload(multiTableLookup, effectiveLanguageCode)
  } else if (hasData) {
    if (!isPlainObject(data)) {
      return Response.json({ error: 'Invalid body', details: { data: ['Must be an object'] } }, { status: 400 })
    }
    payload = data as Record<string, unknown>
  }

  if (!payload) {
    return Response.json({ error: 'Invalid body', details: { data: ['Missing column payload'] } }, { status: 400 })
  }

  const auditDetails = {
    upstreamApi: COLUMN_UPSTREAM,
    actorRole: getRoleFromSession(session),
    changedFields: Object.keys(payload),
  }
  // No try/catch in this module and every upstream failure returns rather than
  // throwing, so each exit records its own result explicitly.
  const auditFailure = (error: unknown, published?: boolean) =>
    logSensitiveActionFailure({
      request,
      session,
      operation: COLUMN_CREATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseColumn',
      targetId: tableLogicalName,
      error,
      details: published === undefined ? auditDetails : { ...auditDetails, published },
    })

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    await auditFailure({ statusCode: 401 })
    return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const escapedTable = escapeODataStringLiteral(tableLogicalName)
  const url = `${baseUrl}/EntityDefinitions(LogicalName='${escapedTable}')/Attributes`

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'MSCRM.MergeLabels': 'true',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    await auditFailure({ statusCode: response.status })
    return Response.json({ error: text || 'Failed to create column definition' }, { status: response.status })
  }

  let representation: Record<string, unknown> | null = null
  try {
    if (response.status !== 204) {
      representation = (await response.json()) as Record<string, unknown>
    }
  } catch {
    representation = null
  }

  if (publish) {
    const publishResult = await publishTableCustomizations(instanceUrl, tableLogicalName)
    if (!publishResult.ok) {
      await auditFailure({ statusCode: publishResult.status }, false)
      return Response.json(
        {
          error: publishResult.error,
          created: true,
          published: false,
        },
        { status: publishResult.status }
      )
    }
  }

  await logSensitiveActionSuccess({
    request,
    session,
    operation: COLUMN_CREATE_OPERATION,
    service: 'PowerPlatform',
    targetType: 'dataverseColumn',
    targetId: tableLogicalName,
    details: { ...auditDetails, published: Boolean(publish) },
  })
  return Response.json({
    created: true,
    published: Boolean(publish),
    column: representation,
  })
}

export async function PATCH(request: Request) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = UpdateBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid body', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, tableLogicalName, columnLogicalName, data, publish, multiTableLookup, languageCode } = parsed.data
  const effectiveLanguageCode = languageCode ?? 1033
  const hasData = data !== undefined
  const hasMultiTableLookup = multiTableLookup !== undefined

  if (hasData && hasMultiTableLookup) {
    return Response.json({ error: 'Invalid body', details: { data: ['Provide either data or multiTableLookup, not both'] } }, { status: 400 })
  }

  let payload: Record<string, unknown> | null = null
  if (hasMultiTableLookup) {
    payload = buildMultiTableLookupUpdatePayload(multiTableLookup, effectiveLanguageCode)
  } else if (hasData) {
    if (!isPlainObject(data)) {
      return Response.json({ error: 'Invalid body', details: { data: ['Must be an object'] } }, { status: 400 })
    }
    payload = data as Record<string, unknown>
  }

  if (!payload) {
    return Response.json({ error: 'Invalid body', details: { data: ['Missing column payload'] } }, { status: 400 })
  }

  const auditDetails = {
    upstreamApi: COLUMN_UPSTREAM,
    actorRole: getRoleFromSession(session),
    tableLogicalName,
    changedFields: Object.keys(payload),
  }
  const auditFailure = (error: unknown, published?: boolean) =>
    logSensitiveActionFailure({
      request,
      session,
      operation: COLUMN_UPDATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseColumn',
      targetId: columnLogicalName,
      error,
      details: published === undefined ? auditDetails : { ...auditDetails, published },
    })

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    await auditFailure({ statusCode: 401 })
    return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const escapedTable = escapeODataStringLiteral(tableLogicalName)
  const escapedColumn = escapeODataStringLiteral(columnLogicalName)
  const url = `${baseUrl}/EntityDefinitions(LogicalName='${escapedTable}')/Attributes(LogicalName='${escapedColumn}')`

  const response = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'MSCRM.MergeLabels': 'true',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    await auditFailure({ statusCode: response.status })
    return Response.json({ error: text || 'Failed to update column definition' }, { status: response.status })
  }

  let representation: Record<string, unknown> | null = null
  try {
    if (response.status !== 204) {
      representation = (await response.json()) as Record<string, unknown>
    }
  } catch {
    representation = null
  }

  if (publish) {
    const publishResult = await publishTableCustomizations(instanceUrl, tableLogicalName)
    if (!publishResult.ok) {
      await auditFailure({ statusCode: publishResult.status }, false)
      return Response.json(
        {
          error: publishResult.error,
          updated: true,
          published: false,
        },
        { status: publishResult.status }
      )
    }
  }

  await logSensitiveActionSuccess({
    request,
    session,
    operation: COLUMN_UPDATE_OPERATION,
    service: 'PowerPlatform',
    targetType: 'dataverseColumn',
    targetId: columnLogicalName,
    details: { ...auditDetails, published: Boolean(publish) },
  })
  return Response.json({
    updated: true,
    published: Boolean(publish),
    column: representation,
  })
}
