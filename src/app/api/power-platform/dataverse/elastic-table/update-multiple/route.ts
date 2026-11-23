import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { dataverseUrlSchema } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { z } from 'zod'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// SECURITY (HI-11): pin instanceUrl to canonical Dataverse hostnames to block SSRF / host-targeting.

const GuidSchema = z
  .string()
  .trim()
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
    'Expected a GUID'
  )

const NonEmptyRecordSchema = z
  .record(z.string(), z.any())
  .refine((obj) => Object.keys(obj).length > 0, 'Expected at least one field to update')

const DataverseElasticUpdateMultipleSchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
    entitySetName: z.string().min(1).max(200).trim(),
    tableLogicalName: z.string().min(1).max(200).trim(),
    primaryIdAttribute: z.string().min(1).max(200).trim(),
    rows: z
      .array(
        z.object({
          id: GuidSchema,
          partitionid: z.string().min(1).max(1024).trim().optional(),
          data: NonEmptyRecordSchema,
        })
      )
      .min(1)
      .max(1000),
  })
  .strict()

function stripReservedFields(data: Record<string, any>) {
  const { ['@odata.type']: _odataType, ['@odata.id']: _odataId, ...rest } = data
  return rest
}

export async function POST(request: Request) {
  // Verify authentication FIRST
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Bulk row mutation overwrites existing data in place with no undo.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const auditBase = {
    request,
    session,
    operation: 'dataverse.elastic_table.update_multiple',
    service: 'power-platform' as const,
    targetType: 'dataverse-table',
  }

  // Hoisted so the outer catch (including the abort branch) can still say what
  // was being written.
  let auditDetails: Record<string, unknown> = {}
  let targetId: string | undefined

  try {
    const rawBody = await request.json()
    const parsed = DataverseElasticUpdateMultipleSchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const { instanceUrl, entitySetName, tableLogicalName, primaryIdAttribute, rows } = parsed.data

    targetId = tableLogicalName
    auditDetails = {
      instanceUrl,
      tableLogicalName,
      requestedCount: rows.length,
      // Field names only — the row values are business data, not a security
      // decision, and could be arbitrarily large.
      changedFields: Array.from(new Set(rows.flatMap((row) => Object.keys(row.data)))),
    }

    const tokens = await getServerTokens()
    if (!tokens?.accessToken) {
      return Response.json(
        { error: 'Unable to obtain user session tokens' },
        { status: 401 }
      )
    }

    let dataverseToken: string
    try {
      dataverseToken = await getDataverseDelegatedToken({
        userAccessToken: tokens.accessToken,
        userIdToken: tokens.idToken ?? undefined,
        refreshToken: tokens.refreshToken ?? undefined,
        instanceUrl,
      })
    } catch (tokenError: any) {
      console.error(
        '[Elastic Table UpdateMultiple] Failed to acquire Dataverse token:',
        tokenError?.message ?? tokenError
      )
      await logSensitiveActionFailure({
        ...auditBase,
        targetId,
        error: tokenError,
        details: auditDetails,
      })
      return toClientError(tokenError, { fallback: 'Failed to acquire Dataverse token', status: 401 })
    }

    const normalizedInstanceUrl = instanceUrl.replace(/\/+$/, '')
    const apiUrl = `${normalizedInstanceUrl}/api/data/v9.2/${entitySetName}/Microsoft.Dynamics.CRM.UpdateMultiple`

    const odataType = `Microsoft.Dynamics.CRM.${tableLogicalName}`
    const targets = rows.map((row) => {
      const sanitized = stripReservedFields(row.data)
      const target: Record<string, unknown> = {
        ...sanitized,
        '@odata.type': odataType,
        [primaryIdAttribute]: row.id,
      }

      if (row.partitionid) {
        target.partitionid = row.partitionid
      }

      return target
    })

    const controller = new AbortController()
    const timeoutMs = 25_000
    const timeout = setTimeout(() => controller.abort(), timeoutMs)

    const response = await fetch(apiUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${dataverseToken}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        'Content-Type': 'application/json; charset=utf-8',
        // Helps return per-row status details for elastic bulk ops when errors occur.
        Prefer: 'odata.include-annotations="*"',
      },
      body: JSON.stringify({ Targets: targets }),
    }).finally(() => clearTimeout(timeout))

    if (response.status === 204) {
      await logSensitiveActionSuccess({
        ...auditBase,
        targetId,
        details: { ...auditDetails, affectedCount: rows.length },
      })
      return Response.json({ success: true, updated: rows.length })
    }

    const text = await response.text()
    let details: unknown = undefined
    try {
      details = text ? JSON.parse(text) : undefined
    } catch {
      details = text
    }

    // Dataverse reports a rejected bulk update as a status code, not a throw.
    await logSensitiveActionFailure({
      ...auditBase,
      targetId,
      error: { statusCode: response.status, message: text.substring(0, 200) },
      details: { ...auditDetails, affectedCount: 0 },
    })

    return Response.json(
      {
        error: 'Dataverse UpdateMultiple failed',
        status: response.status,
        details,
      },
      { status: response.status }
    )
  } catch (error: any) {
    const isAbort = error?.name === 'AbortError'
    if (isAbort) {
      // A client-side abort leaves the outcome indeterminate: Dataverse may
      // have applied all, some, or none of the rows.
      await logSensitiveActionFailure({
        ...auditBase,
        targetId,
        error,
        details: { ...auditDetails, timedOut: true },
      })
      return Response.json(
        {
          error: 'Dataverse UpdateMultiple timed out',
          status: 504,
        },
        { status: 504 }
      )
    }

    console.error('[Elastic Table UpdateMultiple] Error:', error)
    await logSensitiveActionFailure({ ...auditBase, targetId, error, details: auditDetails })
    return toClientError(error, { fallback: 'Internal server error', status: 500 })
  }
}
