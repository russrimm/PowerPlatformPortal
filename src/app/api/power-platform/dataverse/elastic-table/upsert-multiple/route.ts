import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import type { DataverseElasticUpsertMultipleInput } from '@/lib/schemas/dataverse-elastic-upsert-multiple'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { z } from 'zod'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function stripReservedFields(data: Record<string, any>) {
  const { ['@odata.type']: _odataType, ['@odata.id']: _odataId, ...rest } = data
  return rest
}

function looksLikeEntitySetRelativeId(entitySetName: string, odataId: string) {
  return odataId.startsWith(`${entitySetName}(`)
}

export async function POST(request: Request) {
  // Verify authentication FIRST
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Upsert both overwrites existing rows and creates new ones in bulk.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const auditBase = {
    request,
    session,
    operation: 'dataverse.elastic_table.upsert_multiple',
    service: 'power-platform' as const,
    targetType: 'dataverse-table',
  }

  // Hoisted so the outer catch (including the abort branch) can still say what
  // was being written.
  let auditDetails: Record<string, unknown> = {}
  let targetId: string | undefined

  try {
    const rawBody = await request.json()
    // Dynamic import avoids rare cases where Turbopack/Next returns an undefined binding.
    // Also handle ESM/CJS interop where named exports may appear under `default`.
    type ElasticUpsertSchemaModule = typeof import('@/lib/schemas/dataverse-elastic-upsert-multiple')
    const schemaModule: ElasticUpsertSchemaModule & {
      default?: Partial<ElasticUpsertSchemaModule>
    } = await import('@/lib/schemas/dataverse-elastic-upsert-multiple')
    const DataverseElasticUpsertMultipleSchema =
      schemaModule.DataverseElasticUpsertMultipleSchema ??
      schemaModule.default?.DataverseElasticUpsertMultipleSchema

    if (!DataverseElasticUpsertMultipleSchema) {
      return Response.json(
        {
          error: 'Schema load failure',
          details:
            process.env.NODE_ENV === 'production'
              ? undefined
              : { moduleKeys: Object.keys(schemaModule) },
        },
        { status: 500 }
      )
    }

    const parsed = z.safeParse(DataverseElasticUpsertMultipleSchema, rawBody)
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
      changedFields: Array.from(
        new Set(rows.flatMap((r: any) => Object.keys(r.data ?? {})))
      ),
    }

    // SECURITY (HI-11): pin instanceUrl to canonical Dataverse hostnames to block SSRF / host-targeting.
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid or missing instanceUrl' }, { status: 400 })
    }

    const anyUsesId = rows.some((r: any) => 'id' in r)
    if (anyUsesId && !primaryIdAttribute) {
      return Response.json(
        {
          error: 'primaryIdAttribute is required when identifying rows by id/partitionid',
        },
        { status: 400 }
      )
    }

    const anyUsesOdataId = rows.some((r: any) => 'odataId' in r)
    if (anyUsesOdataId) {
      const bad = rows
        .filter((r: any) => 'odataId' in r)
        .find((r: any) => !looksLikeEntitySetRelativeId(entitySetName, r.odataId))

      if (bad) {
        return Response.json(
          {
            error: 'Invalid odataId',
            message: `Expected odataId to start with "${entitySetName}("`,
          },
          { status: 400 }
        )
      }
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
        '[Elastic Table UpsertMultiple] Failed to acquire Dataverse token:',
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
    const apiUrl = `${normalizedInstanceUrl}/api/data/v9.2/${entitySetName}/Microsoft.Dynamics.CRM.UpsertMultiple`

    const odataType = `Microsoft.Dynamics.CRM.${tableLogicalName}`
    const targets = rows.map((row: any) => {
      const sanitized = stripReservedFields(row.data)
      const target: Record<string, unknown> = {
        ...sanitized,
        '@odata.type': odataType,
      }

      if (typeof row.odataId === 'string') {
        target['@odata.id'] = row.odataId
      }

      if (typeof row.id === 'string' && primaryIdAttribute) {
        target[primaryIdAttribute] = row.id
      }

      if (typeof row.partitionid === 'string') {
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
      return Response.json({ success: true, upserted: rows.length })
    }

    const text = await response.text()
    let details: unknown = undefined
    try {
      details = text ? JSON.parse(text) : undefined
    } catch {
      details = text
    }

    // Dataverse reports a rejected bulk upsert as a status code, not a throw.
    await logSensitiveActionFailure({
      ...auditBase,
      targetId,
      error: { statusCode: response.status, message: text.substring(0, 200) },
      details: { ...auditDetails, affectedCount: 0 },
    })

    return Response.json(
      {
        error: 'Dataverse UpsertMultiple failed',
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
          error: 'Dataverse UpsertMultiple timed out',
          status: 504,
        },
        { status: 504 }
      )
    }

    console.error('[Elastic Table UpsertMultiple] Error:', error)
    await logSensitiveActionFailure({ ...auditBase, targetId, error, details: auditDetails })
    return toClientError(error, { fallback: 'Internal server error', status: 500 })
  }
}
