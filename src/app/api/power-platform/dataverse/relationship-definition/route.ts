import { z } from 'zod'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { dataverseUrlSchema } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

const RELATIONSHIP_CREATE_OPERATION = 'DataverseRelationshipCreate'
const RELATIONSHIP_UPDATE_OPERATION = 'DataverseRelationshipUpdate'
const RELATIONSHIP_UPSTREAM = 'Dataverse /api/data/v9.2/RelationshipDefinitions'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// SECURITY (HI-11): pin instanceUrl to canonical Dataverse hostnames to block SSRF / host-targeting.
const CreateBodySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  data: z.unknown(),
  publish: z.boolean().optional(),
  publishLogicalNames: z.array(z.string().trim().min(1).max(120)).optional(),
})

const UpdateBodySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  schemaName: z.string().trim().min(1).max(200),
  data: z.unknown(),
  publish: z.boolean().optional(),
  publishLogicalNames: z.array(z.string().trim().min(1).max(120)).optional(),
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

async function publishEntities(instanceUrl: string, logicalNames: string[]) {
  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) return { ok: false as const, status: 401 as const, error: 'Failed to acquire Dataverse token' }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const url = `${baseUrl}/PublishXml`
  const entityXml = logicalNames.map((name) => `<entity>${name}</entity>`).join('')
  const parameterXml = `<importexportxml><entities>${entityXml}</entities></importexportxml>`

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

  const { instanceUrl, data, publish, publishLogicalNames } = parsed.data
  if (!isPlainObject(data)) {
    return Response.json({ error: 'Invalid body', details: { data: ['Must be an object'] } }, { status: 400 })
  }

  const relationshipSchemaName = typeof data.SchemaName === 'string' ? data.SchemaName : undefined
  const auditDetails = {
    upstreamApi: RELATIONSHIP_UPSTREAM,
    actorRole: getRoleFromSession(session),
    changedFields: Object.keys(data),
  }
  // No try/catch in this module and every upstream failure returns rather than
  // throwing, so each exit records its own result explicitly.
  const auditFailure = (error: unknown, published?: boolean) =>
    logSensitiveActionFailure({
      request,
      session,
      operation: RELATIONSHIP_CREATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseRelationship',
      targetId: relationshipSchemaName,
      error,
      details: published === undefined ? auditDetails : { ...auditDetails, published },
    })

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    await auditFailure({ statusCode: 401 })
    return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const url = `${baseUrl}/RelationshipDefinitions`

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
    body: JSON.stringify(data),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    await auditFailure({ statusCode: response.status })
    return Response.json({ error: text || 'Failed to create relationship definition' }, { status: response.status })
  }

  let representation: Record<string, unknown> | null = null
  try {
    if (response.status !== 204) {
      representation = (await response.json()) as Record<string, unknown>
    }
  } catch {
    representation = null
  }

  if (publish && publishLogicalNames && publishLogicalNames.length > 0) {
    const publishResult = await publishEntities(instanceUrl, publishLogicalNames)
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

  const didPublish = Boolean(publish && publishLogicalNames && publishLogicalNames.length > 0)
  await logSensitiveActionSuccess({
    request,
    session,
    operation: RELATIONSHIP_CREATE_OPERATION,
    service: 'PowerPlatform',
    targetType: 'dataverseRelationship',
    targetId: relationshipSchemaName,
    details: { ...auditDetails, published: didPublish },
  })
  return Response.json({
    created: true,
    published: didPublish,
    relationship: representation,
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

  const { instanceUrl, schemaName, data, publish, publishLogicalNames } = parsed.data
  if (!isPlainObject(data)) {
    return Response.json({ error: 'Invalid body', details: { data: ['Must be an object'] } }, { status: 400 })
  }

  const auditDetails = {
    upstreamApi: RELATIONSHIP_UPSTREAM,
    actorRole: getRoleFromSession(session),
    changedFields: Object.keys(data),
  }
  const auditFailure = (error: unknown, published?: boolean) =>
    logSensitiveActionFailure({
      request,
      session,
      operation: RELATIONSHIP_UPDATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseRelationship',
      targetId: schemaName,
      error,
      details: published === undefined ? auditDetails : { ...auditDetails, published },
    })

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    await auditFailure({ statusCode: 401 })
    return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const escapedSchemaName = escapeODataStringLiteral(schemaName)
  const url = `${baseUrl}/RelationshipDefinitions(SchemaName='${escapedSchemaName}')`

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
    body: JSON.stringify(data),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    await auditFailure({ statusCode: response.status })
    return Response.json({ error: text || 'Failed to update relationship definition' }, { status: response.status })
  }

  let representation: Record<string, unknown> | null = null
  try {
    if (response.status !== 204) {
      representation = (await response.json()) as Record<string, unknown>
    }
  } catch {
    representation = null
  }

  if (publish && publishLogicalNames && publishLogicalNames.length > 0) {
    const publishResult = await publishEntities(instanceUrl, publishLogicalNames)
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

  const didPublish = Boolean(publish && publishLogicalNames && publishLogicalNames.length > 0)
  await logSensitiveActionSuccess({
    request,
    session,
    operation: RELATIONSHIP_UPDATE_OPERATION,
    service: 'PowerPlatform',
    targetType: 'dataverseRelationship',
    targetId: schemaName,
    details: { ...auditDetails, published: didPublish },
  })
  return Response.json({
    updated: true,
    published: didPublish,
    relationship: representation,
  })
}
