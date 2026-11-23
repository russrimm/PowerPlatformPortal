import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { cache1hour } from '@/lib/cache'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const ENTITY_CREATE_OPERATION = 'DataverseTableCreate'
const ENTITY_UPDATE_OPERATION = 'DataverseTableUpdate'
const ENTITY_UPSTREAM = 'Dataverse /api/data/v9.2/EntityDefinitions'

const GetQuerySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  logicalName: z.string().trim().min(1).max(120),
})

const PutBodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  logicalName: z.string().trim().min(1).max(120),
  displayName: z.string().trim().min(1).max(200).optional(),
  displayCollectionName: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().min(1).max(4000).optional(),
  // NOTE: Use `unknown` and validate manually.
  // Zod's `record` rejects certain keys (prototype pollution hardening) with
  // "Invalid key in record", which can break legitimate payloads.
  managedProperties: z.unknown().optional(),
  publish: z.boolean().optional(),
  languageCode: z.number().int().min(1).max(9999).optional(),
})

const PostBodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  data: z.unknown(),
  logicalName: z.string().trim().min(1).max(120).optional(),
  publish: z.boolean().optional(),
})

const PatchBodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  logicalName: z.string().trim().min(1).max(120),
  data: z.unknown(),
  publish: z.boolean().optional(),
})

type AnyRecord = Record<string, any>

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function toDataverseApiBaseUrl(instanceUrl: string) {
  return `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2`
}

function escapeODataStringLiteral(value: string) {
  return value.replace(/'/g, "''")
}

function stripODataKeys(obj: AnyRecord) {
  const clone: AnyRecord = { ...obj }
  for (const key of Object.keys(clone)) {
    if (key.startsWith('@odata.')) delete clone[key]
    if (key.endsWith('@odata.navigationLink')) delete clone[key]
    if (key.endsWith('@odata.associationLink')) delete clone[key]
    if (key.endsWith('@odata.nextLink')) delete clone[key]
    if (key.endsWith('@odata.count')) delete clone[key]
  }
  return clone
}

function updateDataverseLabel(existing: AnyRecord | undefined, newText: string, languageCode: number) {
  const label: AnyRecord = existing && typeof existing === 'object' ? { ...existing } : {}

  const localizedLabels: AnyRecord[] = Array.isArray(label.LocalizedLabels) ? [...label.LocalizedLabels] : []
  const userLocalizedLabel = label.UserLocalizedLabel

  const preferredLanguageCode =
    typeof userLocalizedLabel?.LanguageCode === 'number'
      ? userLocalizedLabel.LanguageCode
      : typeof localizedLabels[0]?.LanguageCode === 'number'
        ? localizedLabels[0].LanguageCode
        : languageCode

  const idx = localizedLabels.findIndex((l) => l && l.LanguageCode === preferredLanguageCode)

  if (idx >= 0) {
    localizedLabels[idx] = { ...localizedLabels[idx], Label: newText, LanguageCode: preferredLanguageCode }
  } else {
    localizedLabels.push({ Label: newText, LanguageCode: preferredLanguageCode })
  }

  label.LocalizedLabels = localizedLabels

  if (userLocalizedLabel && typeof userLocalizedLabel === 'object') {
    label.UserLocalizedLabel = {
      ...userLocalizedLabel,
      Label: newText,
      LanguageCode: preferredLanguageCode,
    }
  }

  return label
}

async function fetchEntityDefinition(instanceUrl: string, logicalName: string) {
  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) return { ok: false as const, status: 401 as const, error: 'Failed to acquire Dataverse token' }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const escapedLogicalName = escapeODataStringLiteral(logicalName)
  const url = `${baseUrl}/EntityDefinitions(LogicalName='${escapedLogicalName}')`

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Accept: 'application/json',
    },
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    return {
      ok: false as const,
      status: response.status as number,
      error: text || 'Failed to fetch EntityDefinition',
    }
  }

  const entity = (await response.json()) as AnyRecord
  return { ok: true as const, status: 200 as const, entity }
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

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const url = new URL(req.url)
  const parsed = GetQuerySchema.safeParse({
    instanceUrl: url.searchParams.get('instanceUrl'),
    logicalName: url.searchParams.get('logicalName'),
  })

  if (!parsed.success) {
    return Response.json({ error: 'Invalid query', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const result = await fetchEntityDefinition(parsed.data.instanceUrl, parsed.data.logicalName)
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status })
  }

  const entity = result.entity
  return Response.json({
    logicalName: entity.LogicalName,
    schemaName: entity.SchemaName,
    displayName: entity.DisplayName?.UserLocalizedLabel?.Label ?? null,
    displayCollectionName: entity.DisplayCollectionName?.UserLocalizedLabel?.Label ?? null,
    description:
      entity.Description?.UserLocalizedLabel?.Label ??
      (Array.isArray(entity.Description?.LocalizedLabels) ? entity.Description?.LocalizedLabels?.[0]?.Label : null) ??
      null,
    entity,
  })
}

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = PostBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid body', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, data, logicalName, publish } = parsed.data
  if (!isPlainObject(data)) {
    return Response.json({ error: 'Invalid body', details: { data: ['Must be an object'] } }, { status: 400 })
  }

  const targetName =
    (typeof logicalName === 'string' && logicalName) ||
    (typeof (data as AnyRecord).LogicalName === 'string' ? (data as AnyRecord).LogicalName : null) ||
    'unknown'
  const auditDetails = {
    upstreamApi: ENTITY_UPSTREAM,
    actorRole: getRoleFromSession(session),
    changedFields: Object.keys(data),
  }
  // Nothing in this module throws — every upstream failure returns — so each
  // exit has to record its own result or the action vanishes from the trail.
  const auditFailure = (error: unknown, published?: boolean) =>
    logSensitiveActionFailure({
      request: req,
      session,
      operation: ENTITY_CREATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseTable',
      targetId: targetName,
      error,
      details: published === undefined ? auditDetails : { ...auditDetails, published },
    })

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    await auditFailure({ statusCode: 401 })
    return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const url = `${baseUrl}/EntityDefinitions`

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
    return Response.json({ error: text || 'Failed to create EntityDefinition' }, { status: response.status })
  }

  let representation: AnyRecord | null = null
  try {
    if (response.status !== 204) {
      representation = (await response.json()) as AnyRecord
    }
  } catch {
    representation = null
  }

  const publishLogicalName =
    typeof logicalName === 'string' && logicalName.length > 0
      ? logicalName
      : typeof (data as AnyRecord).LogicalName === 'string'
        ? (data as AnyRecord).LogicalName
        : null

  if (publish && publishLogicalName) {
    const publishResult = await publishTableCustomizations(instanceUrl, publishLogicalName)
    if (!publishResult.ok) {
      // The table exists but the customization is not live. Record it as a
      // partial result rather than losing the create entirely.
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
    request: req,
    session,
    operation: ENTITY_CREATE_OPERATION,
    service: 'PowerPlatform',
    targetType: 'dataverseTable',
    targetId: targetName,
    details: { ...auditDetails, published: Boolean(publish && publishLogicalName) },
  })
  return Response.json({
    created: true,
    published: Boolean(publish && publishLogicalName),
    entity: representation,
  })
}

export async function PATCH(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = PatchBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid body', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, logicalName, data, publish } = parsed.data
  if (!isPlainObject(data)) {
    return Response.json({ error: 'Invalid body', details: { data: ['Must be an object'] } }, { status: 400 })
  }

  const auditDetails = {
    upstreamApi: ENTITY_UPSTREAM,
    actorRole: getRoleFromSession(session),
    changedFields: Object.keys(data),
  }
  const auditFailure = (error: unknown, published?: boolean) =>
    logSensitiveActionFailure({
      request: req,
      session,
      operation: ENTITY_UPDATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseTable',
      targetId: logicalName,
      error,
      details: published === undefined ? auditDetails : { ...auditDetails, published },
    })

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    await auditFailure({ statusCode: 401 })
    return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const escapedLogicalName = escapeODataStringLiteral(logicalName)
  const url = `${baseUrl}/EntityDefinitions(LogicalName='${escapedLogicalName}')`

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
    return Response.json({ error: text || 'Failed to update EntityDefinition' }, { status: response.status })
  }

  let representation: AnyRecord | null = null
  try {
    if (response.status !== 204) {
      representation = (await response.json()) as AnyRecord
    }
  } catch {
    representation = null
  }

  if (publish) {
    const publishResult = await publishTableCustomizations(instanceUrl, logicalName)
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
    request: req,
    session,
    operation: ENTITY_UPDATE_OPERATION,
    service: 'PowerPlatform',
    targetType: 'dataverseTable',
    targetId: logicalName,
    details: { ...auditDetails, published: Boolean(publish) },
  })
  return Response.json({
    updated: true,
    published: Boolean(publish),
    logicalName,
    entity: representation,
  })
}

export async function PUT(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = PutBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid body', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, logicalName, displayName, displayCollectionName, description } = parsed.data
  const managedProperties: Record<string, boolean> = {}
  const managedRaw = parsed.data.managedProperties
  if (managedRaw !== undefined) {
    if (!managedRaw || typeof managedRaw !== 'object' || Array.isArray(managedRaw)) {
      return Response.json({ error: 'Invalid body', details: { managedProperties: ['Must be an object'] } }, { status: 400 })
    }

    for (const [key, val] of Object.entries(managedRaw as Record<string, unknown>)) {
      // Prevent prototype pollution
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        return Response.json({ error: 'Invalid body', details: { managedProperties: ['Invalid key in record'] } }, { status: 400 })
      }
      if (typeof val !== 'boolean') {
        return Response.json(
          { error: 'Invalid body', details: { managedProperties: [`Value for ${key} must be boolean`] } },
          { status: 400 }
        )
      }
      managedProperties[key] = val
    }
  }
  const publish = parsed.data.publish !== false
  const languageCode = parsed.data.languageCode ?? 1033

  const auditDetails = {
    upstreamApi: ENTITY_UPSTREAM,
    actorRole: getRoleFromSession(session),
    changedFields: [
      ...(displayName ? ['DisplayName'] : []),
      ...(displayCollectionName ? ['DisplayCollectionName'] : []),
      ...(description ? ['Description'] : []),
      ...Object.keys(managedProperties),
    ],
  }
  const auditFailure = (error: unknown, published?: boolean) =>
    logSensitiveActionFailure({
      request: req,
      session,
      operation: ENTITY_UPDATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseTable',
      targetId: logicalName,
      error,
      details: published === undefined ? auditDetails : { ...auditDetails, published },
    })

  const current = await fetchEntityDefinition(instanceUrl, logicalName)
  if (!current.ok) {
    await auditFailure({ statusCode: current.status })
    return Response.json({ error: current.error }, { status: current.status })
  }

  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    await auditFailure({ statusCode: 401 })
    return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const baseUrl = toDataverseApiBaseUrl(instanceUrl)
  const escapedLogicalName = escapeODataStringLiteral(logicalName)
  const url = `${baseUrl}/EntityDefinitions(LogicalName='${escapedLogicalName}')`

  // IMPORTANT: Dataverse metadata endpoints can return many read-only fields.
  // PUTing the full EntityDefinition back often causes 400 errors.
  // Build a minimal payload with only the properties we intend to update.
  const updatePayload: AnyRecord = {
    LogicalName: current.entity.LogicalName,
  }

  if (typeof displayName === 'string' && displayName.length > 0) {
    updatePayload.DisplayName = updateDataverseLabel(current.entity.DisplayName, displayName, languageCode)
  }

  if (typeof displayCollectionName === 'string' && displayCollectionName.length > 0) {
    updatePayload.DisplayCollectionName = updateDataverseLabel(
      current.entity.DisplayCollectionName,
      displayCollectionName,
      languageCode
    )
  }

  if (typeof description === 'string' && description.length > 0) {
    updatePayload.Description = updateDataverseLabel(current.entity.Description, description, languageCode)
  }

  for (const [propName, newValue] of Object.entries(managedProperties)) {
    const existingProp = current.entity[propName]
    if (!existingProp || typeof existingProp !== 'object' || Array.isArray(existingProp)) {
      return Response.json({ error: `Invalid managed property: ${propName}` }, { status: 400 })
    }

    const canBeChanged = (existingProp as AnyRecord).CanBeChanged
    const currentValue = (existingProp as AnyRecord).Value

    if (canBeChanged !== true) {
      return Response.json({ error: `Managed property not changeable: ${propName}` }, { status: 400 })
    }

    if (typeof currentValue !== 'boolean') {
      return Response.json({ error: `Managed property is not boolean: ${propName}` }, { status: 400 })
    }

    const propUpdate = stripODataKeys(existingProp as AnyRecord)
    propUpdate.Value = newValue
    updatePayload[propName] = propUpdate
  }

  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'MSCRM.MergeLabels': 'true',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(updatePayload),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    await auditFailure({ statusCode: response.status })
    return Response.json({ error: text || 'Failed to update EntityDefinition' }, { status: response.status })
  }

  if (publish) {
    const publishResult = await publishTableCustomizations(instanceUrl, logicalName)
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

  let representation: AnyRecord | null = null
  try {
    if (response.status !== 204) {
      representation = (await response.json()) as AnyRecord
    }
  } catch {
    representation = null
  }

  await logSensitiveActionSuccess({
    request: req,
    session,
    operation: ENTITY_UPDATE_OPERATION,
    service: 'PowerPlatform',
    targetType: 'dataverseTable',
    targetId: logicalName,
    details: { ...auditDetails, published: publish },
  })
  return Response.json({
    updated: true,
    published: publish,
    logicalName,
    displayName: displayName ?? null,
    displayCollectionName: displayCollectionName ?? null,
    description: description ?? null,
    entity: representation,
  })
}
