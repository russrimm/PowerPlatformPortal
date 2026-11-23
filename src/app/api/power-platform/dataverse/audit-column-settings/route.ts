// GET   /api/power-platform/dataverse/audit-column-settings?instanceUrl=...&logicalName=account&filter=all|enabled|disabled
// PATCH /api/power-platform/dataverse/audit-column-settings
//
// Retrieve and update column-level audit configuration for a specific table.
// Reference:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/auditing/configure?tabs=webapi#detect-which-columns-are-enabled-for-auditing
//
// GET  — lists columns of a table with their IsAuditEnabled BooleanManagedProperty.
//         filter=all (default) | enabled | disabled
//
// PATCH — sets IsAuditEnabled.Value for a single column (identified by its MetadataId
//          or logicalName) and optionally publishes the customization.

import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientErrorResponse } from '@/lib/api-errors'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { GuidSchema } from '@/lib/schemas/primitives'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

const COLUMN_AUDIT_UPSTREAM = 'dataverse/EntityDefinitions/Attributes'
const COLUMN_AUDIT_OPERATION = 'DataverseColumnAuditSettingUpdate'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// ─── Schemas ───────────────────────────────────────────────────────────────

const GetQuerySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  // Table logical name (e.g. "account")
  logicalName: z.string().trim().min(1).max(120),
  filter: z.enum(['all', 'enabled', 'disabled']).default('all'),
})

const PatchBodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  // Table logical name
  tableLogicalName: z.string().trim().min(1).max(120),
  // Column to update — either MetadataId (GUID) or logical name.
  // GuidSchema, not z.uuid(): Dataverse MetadataIds are GUIDs by shape but not
  // always RFC 4122 by content, and Zod 4's uuid() enforces the version and
  // variant nibbles.
  metadataId: GuidSchema.optional(),
  columnLogicalName: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean(),
  publish: z.boolean().default(true),
}).refine(
  (d) => d.metadataId !== undefined || d.columnLogicalName !== undefined,
  { message: 'Provide either metadataId or columnLogicalName' },
)

// ─── Helpers ───────────────────────────────────────────────────────────────

function toBaseUrl(instanceUrl: string) {
  return `${instanceUrl.replace(/\/+$/, '')}/api/data/v9.2`
}

function escapeOData(value: string) {
  return value.replace(/'/g, "''")
}

async function publishTable(baseUrl: string, token: string, tableLogicalName: string) {
  const parameterXml = `<importexportxml><entities><entity>${tableLogicalName}</entity></entities></importexportxml>`
  const res = await fetch(`${baseUrl}/PublishXml`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
    },
    body: JSON.stringify({ ParameterXml: parameterXml }),
  })
  return res
}

// ─── GET ───────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const url = new URL(req.url)
  const parsed = GetQuerySchema.safeParse({
    instanceUrl: url.searchParams.get('instanceUrl'),
    logicalName: url.searchParams.get('logicalName'),
    filter: url.searchParams.get('filter') ?? 'all',
  })
  if (!parsed.success) {
    return Response.json({ error: 'Invalid query', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, logicalName, filter } = parsed.data

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })

    const baseUrl = toBaseUrl(instanceUrl)
    const escapedLogicalName = escapeOData(logicalName)

    let dvUrl = `${baseUrl}/EntityDefinitions(LogicalName='${escapedLogicalName}')/Attributes?$select=LogicalName,AttributeType,IsAuditEnabled`

    if (filter === 'enabled') {
      dvUrl += `&$filter=IsAuditEnabled/Value eq true`
    } else if (filter === 'disabled') {
      dvUrl += `&$filter=IsAuditEnabled/Value eq false`
    }

    const res = await fetch(dvUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-Version': '4.0',
        'OData-MaxVersion': '4.0',
      },
    })

    const rawText = await res.text()
    let json: Record<string, unknown>
    try { json = JSON.parse(rawText) } catch { json = { raw: rawText } }

    if (!res.ok) {
      let hint: string | undefined
      if (res.status === 404) hint = `Table '${logicalName}' not found in this environment.`
      return toClientErrorResponse({ statusCode: res.status }, {
        fallback: 'Failed to retrieve column audit settings',
        extra: { status: res.status, hint },
        logPrefix: 'audit-column-settings GET',
      })
    }

    type ColRow = {
      LogicalName?: string
      AttributeType?: string
      MetadataId?: string
      IsAuditEnabled?: { Value?: boolean; CanBeChanged?: boolean }
    }
    const rows = (json?.value as ColRow[] | undefined) ?? []
    const columns = rows.map((row) => ({
      logicalName: row.LogicalName,
      attributeType: row.AttributeType,
      metadataId: row.MetadataId,
      isAuditEnabled: row.IsAuditEnabled?.Value ?? false,
      canBeChanged: row.IsAuditEnabled?.CanBeChanged ?? true,
    }))

    return Response.json({ tableLogicalName: logicalName, columns, count: columns.length })
  } catch (e) {
    return toClientErrorResponse(e, {
      fallback: 'Failed to retrieve column audit settings',
      status: 500,
      logPrefix: 'audit-column-settings GET',
    })
  }
}

// ─── PATCH ─────────────────────────────────────────────────────────────────

export async function PATCH(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let rawBody: unknown
  try { rawBody = await req.json() } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = PatchBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid body', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, tableLogicalName, metadataId, columnLogicalName, enabled, publish } = parsed.data

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })

    const baseUrl = toBaseUrl(instanceUrl)
    const escapedTableLogicalName = escapeOData(tableLogicalName)

    // Resolve the MetadataId when only logical name is provided
    let resolvedMetadataId = metadataId
    if (!resolvedMetadataId) {
      const escapedColName = escapeOData(columnLogicalName!)
      const lookupUrl = `${baseUrl}/EntityDefinitions(LogicalName='${escapedTableLogicalName}')/Attributes?$select=LogicalName,MetadataId&$filter=LogicalName eq '${escapedColName}'`
      const lookupRes = await fetch(lookupUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'OData-Version': '4.0',
          'OData-MaxVersion': '4.0',
        },
      })
      if (!lookupRes.ok) {
        return Response.json(
          { error: `Failed to resolve column '${columnLogicalName}'`, status: lookupRes.status },
          { status: lookupRes.status },
        )
      }
      const lookupJson = await lookupRes.json() as { value?: { MetadataId?: string }[] }
      resolvedMetadataId = lookupJson?.value?.[0]?.MetadataId
      if (!resolvedMetadataId) {
        return Response.json(
          { error: `Column '${columnLogicalName}' not found on table '${tableLogicalName}'` },
          { status: 404 },
        )
      }
    }

    const patchUrl = `${baseUrl}/EntityDefinitions(LogicalName='${escapedTableLogicalName}')/Attributes(${resolvedMetadataId})`

    const res = await fetch(patchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'OData-Version': '4.0',
        'OData-MaxVersion': '4.0',
        'MSCRM.MergeLabels': 'true',
      },
      body: JSON.stringify({
        IsAuditEnabled: {
          Value: enabled,
          CanBeChanged: true,
          ManagedPropertyLogicalName: 'canmodifyauditsettings',
        },
      }),
    })

    if (!res.ok) {
      let hint: string | undefined
      if (res.status === 403) hint = 'Requires System Administrator or System Customizer role.'
      if (res.status === 400) hint = 'CanBeChanged may be false for this column (managed solution restriction).'

      await logSensitiveActionFailure({
        request: req,
        session,
        operation: COLUMN_AUDIT_OPERATION,
        service: 'PowerPlatform',
        targetType: 'dataverseColumn',
        targetId: `${tableLogicalName}.${columnLogicalName ?? resolvedMetadataId}`,
        error: { statusCode: res.status },
        details: {
          upstreamApi: COLUMN_AUDIT_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          auditEnabled: enabled,
        },
      })

      return toClientErrorResponse({ statusCode: res.status }, {
        fallback: 'Failed to update column audit setting',
        extra: { status: res.status, hint },
        logPrefix: 'audit-column-settings PATCH',
      })
    }

    // Column-level auditing controls whether field changes are recorded at all,
    // so disabling it must itself be attributable.
    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: COLUMN_AUDIT_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseColumn',
      targetId: `${tableLogicalName}.${columnLogicalName ?? resolvedMetadataId}`,
      details: {
        upstreamApi: COLUMN_AUDIT_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: res.status,
        auditEnabled: enabled,
      },
    })

    let published = false
    if (publish) {
      const pubRes = await publishTable(baseUrl, token, tableLogicalName)
      published = pubRes.ok
      if (!pubRes.ok) {
        return Response.json(
          {
            updated: true,
            published: false,
            publishError: `PublishXml failed (${pubRes.status})`,
          },
          { status: pubRes.status },
        )
      }
    }

    return Response.json({
      updated: true,
      published,
      tableLogicalName,
      columnLogicalName: columnLogicalName ?? null,
      metadataId: resolvedMetadataId,
      enabled,
    })
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: COLUMN_AUDIT_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseColumn',
      targetId: `${tableLogicalName}.${columnLogicalName ?? metadataId ?? ''}`,
      error: e,
      details: {
        upstreamApi: COLUMN_AUDIT_UPSTREAM,
        actorRole: getRoleFromSession(session),
        auditEnabled: enabled,
      },
    })
    return toClientErrorResponse(e, {
      fallback: 'Failed to update column audit settings',
      status: 500,
      logPrefix: 'audit-column-settings PATCH',
    })
  }
}
