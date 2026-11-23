// GET   /api/power-platform/dataverse/audit-table-settings?instanceUrl=...&filter=all|enabled|disabled
// PATCH /api/power-platform/dataverse/audit-table-settings
//
// Retrieve and update table-level audit configuration.
// Reference:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/auditing/configure?tabs=webapi#configure-tables-and-columns
//
// GET  — lists all public tables with their IsAuditEnabled BooleanManagedProperty.
//         filter=all (default) | enabled | disabled
//
// PATCH — sets IsAuditEnabled.Value for a single table and optionally publishes
//          the customization so the change takes effect immediately.

import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientErrorResponse } from '@/lib/api-errors'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

const TABLE_AUDIT_UPSTREAM = 'dataverse/EntityDefinitions'
const TABLE_AUDIT_OPERATION = 'DataverseTableAuditSettingUpdate'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// ─── Schemas ───────────────────────────────────────────────────────────────

const GetQuerySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  filter: z.enum(['all', 'enabled', 'disabled']).default('all'),
  // Optional: restrict to a single table
  logicalName: z.string().trim().min(1).max(120).optional(),
})

const PatchBodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  logicalName: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
  // Publish the customization after the update (default true)
  publish: z.boolean().default(true),
})

// ─── Helpers ───────────────────────────────────────────────────────────────

function toBaseUrl(instanceUrl: string) {
  return `${instanceUrl.replace(/\/+$/, '')}/api/data/v9.2`
}

function escapeOData(value: string) {
  return value.replace(/'/g, "''")
}

async function publishTable(baseUrl: string, token: string, logicalName: string) {
  const parameterXml = `<importexportxml><entities><entity>${logicalName}</entity></entities></importexportxml>`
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
    filter: url.searchParams.get('filter') ?? 'all',
    logicalName: url.searchParams.get('logicalName') ?? undefined,
  })
  if (!parsed.success) {
    return Response.json({ error: 'Invalid query', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, filter, logicalName } = parsed.data

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })

    const baseUrl = toBaseUrl(instanceUrl)

    // Build filter clause
    const filterClauses: string[] = ['IsPrivate eq false']
    if (filter === 'enabled')  filterClauses.push('IsAuditEnabled/Value eq true')
    if (filter === 'disabled') filterClauses.push('IsAuditEnabled/Value eq false')
    if (logicalName) {
      filterClauses.push(`LogicalName eq '${escapeOData(logicalName)}'`)
    }

    const odataFilter = encodeURIComponent(filterClauses.join(' and '))
    const select = encodeURIComponent('LogicalName,SchemaName,DisplayName,IsAuditEnabled')
    const dvUrl = `${baseUrl}/EntityDefinitions?$select=${select}&$filter=${odataFilter}`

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
      return toClientErrorResponse({ statusCode: res.status }, {
        fallback: 'Failed to retrieve table audit settings',
        extra: { status: res.status },
        logPrefix: 'audit-table-settings GET',
      })
    }

    type TableRow = {
      LogicalName?: string
      SchemaName?: string
      DisplayName?: { UserLocalizedLabel?: { Label?: string } }
      IsAuditEnabled?: { Value?: boolean; CanBeChanged?: boolean }
    }
    const rows = (json?.value as TableRow[] | undefined) ?? []
    const tables = rows.map((row) => ({
      logicalName: row.LogicalName,
      schemaName: row.SchemaName,
      displayName: row.DisplayName?.UserLocalizedLabel?.Label ?? null,
      isAuditEnabled: row.IsAuditEnabled?.Value ?? false,
      canBeChanged: row.IsAuditEnabled?.CanBeChanged ?? true,
    }))

    return Response.json({ tables, count: tables.length })
  } catch (e) {
    return toClientErrorResponse(e, {
      fallback: 'Failed to retrieve table audit settings',
      status: 500,
      logPrefix: 'audit-table-settings GET',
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

  const { instanceUrl, logicalName, enabled, publish } = parsed.data

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })

    const baseUrl = toBaseUrl(instanceUrl)
    const escapedLogicalName = escapeOData(logicalName)
    const patchUrl = `${baseUrl}/EntityDefinitions(LogicalName='${escapedLogicalName}')`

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
      if (res.status === 400) hint = 'CanBeChanged may be false for this table (managed solution restriction).'

      await logSensitiveActionFailure({
        request: req,
        session,
        operation: TABLE_AUDIT_OPERATION,
        service: 'PowerPlatform',
        targetType: 'dataverseTable',
        targetId: logicalName,
        error: { statusCode: res.status },
        details: {
          upstreamApi: TABLE_AUDIT_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          auditEnabled: enabled,
        },
      })

      return toClientErrorResponse({ statusCode: res.status }, {
        fallback: 'Failed to update table audit setting',
        extra: { status: res.status, hint },
        logPrefix: 'audit-table-settings PATCH',
      })
    }

    // Turning table auditing off removes the upstream record of data changes,
    // so the portal keeps its own trace of who did it.
    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: TABLE_AUDIT_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseTable',
      targetId: logicalName,
      details: {
        upstreamApi: TABLE_AUDIT_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: res.status,
        auditEnabled: enabled,
      },
    })

    let published = false
    if (publish) {
      const pubRes = await publishTable(baseUrl, token, logicalName)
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

    return Response.json({ updated: true, published, logicalName, enabled })
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: TABLE_AUDIT_OPERATION,
      service: 'PowerPlatform',
      targetType: 'dataverseTable',
      targetId: logicalName,
      error: e,
      details: {
        upstreamApi: TABLE_AUDIT_UPSTREAM,
        actorRole: getRoleFromSession(session),
        auditEnabled: enabled,
      },
    })
    return toClientErrorResponse(e, {
      fallback: 'Failed to update table audit settings',
      status: 500,
      logPrefix: 'audit-table-settings PATCH',
    })
  }
}
