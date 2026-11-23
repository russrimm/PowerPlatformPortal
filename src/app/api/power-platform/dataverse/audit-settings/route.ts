// GET  /api/power-platform/dataverse/audit-settings?instanceUrl=...
// PATCH /api/power-platform/dataverse/audit-settings
//
// Retrieve and update the five organization-level audit configuration fields
// documented at:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/auditing/configure?tabs=webapi#configure-organization-settings
//
// GET  — returns isauditenabled, auditretentionperiodv2, isuseraccessauditenabled,
//         useraccessauditinginterval, auditsettings (parsed JSON), and organizationid.
//
// PATCH — accepts any subset of those fields and writes them back with a single
//          PATCH to organizations([organizationid]).

import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientErrorResponse } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { isValidDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// ─── Schemas ───────────────────────────────────────────────────────────────

const GetQuerySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
})

const PatchBodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  isauditenabled: z.boolean().optional(),
  auditretentionperiodv2: z.number().int().min(-1).max(365000).optional(),
  isuseraccessauditenabled: z.boolean().optional(),
  useraccessauditinginterval: z.number().int().min(1).max(8760).optional(),
  // auditsettings is a JSON string on the wire; accept either an object (we
  // serialize it) or a pre-serialized string.
  auditsettings: z.union([z.record(z.string(), z.unknown()), z.string()]).optional(),
})

// ─── Helpers ───────────────────────────────────────────────────────────────

const AUDIT_FIELDS = [
  'organizationid',
  'auditsettings',
  'isauditenabled',
  'auditretentionperiodv2',
  'isuseraccessauditenabled',
  'useraccessauditinginterval',
] as const

function toBaseUrl(instanceUrl: string) {
  return `${instanceUrl.replace(/\/+$/, '')}/api/data/v9.2`
}

async function getOrganizationId(baseUrl: string, token: string): Promise<string> {
  const res = await fetch(`${baseUrl}/WhoAmI`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
    },
  })
  if (!res.ok) throw new Error(`WhoAmI failed: ${res.status}`)
  const json = await res.json() as Record<string, unknown>
  const id = json?.OrganizationId ?? json?.organizationId
  if (typeof id !== 'string' || !id) throw new Error('WhoAmI did not return OrganizationId')
  return id
}

// ─── GET ───────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const url = new URL(req.url)
  const parsed = GetQuerySchema.safeParse({ instanceUrl: url.searchParams.get('instanceUrl') })
  if (!parsed.success) {
    return Response.json({ error: 'Invalid query', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl } = parsed.data

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })

    const baseUrl = toBaseUrl(instanceUrl)
    const select = AUDIT_FIELDS.join(',')
    const res = await fetch(`${baseUrl}/organizations?$select=${select}`, {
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
        fallback: 'Failed to retrieve organization audit settings',
        extra: { status: res.status },
        logPrefix: 'audit-settings GET',
      })
    }

    const row = (json?.value as Record<string, unknown>[] | undefined)?.[0] ?? json
    const auditsettingsRaw = row?.auditsettings
    let auditsettingsParsed: Record<string, unknown> | null = null
    if (typeof auditsettingsRaw === 'string' && auditsettingsRaw.trim()) {
      try { auditsettingsParsed = JSON.parse(auditsettingsRaw) } catch { /* keep null */ }
    }

    return Response.json({
      organizationid: row?.organizationid,
      isauditenabled: row?.isauditenabled,
      auditretentionperiodv2: row?.auditretentionperiodv2,
      isuseraccessauditenabled: row?.isuseraccessauditenabled,
      useraccessauditinginterval: row?.useraccessauditinginterval,
      auditsettings: auditsettingsParsed ?? auditsettingsRaw ?? null,
    })
  } catch (e) {
    return toClientErrorResponse(e, {
      fallback: 'Failed to retrieve organization audit settings',
      status: 500,
      logPrefix: 'audit-settings GET',
    })
  }
}

// ─── PATCH ─────────────────────────────────────────────────────────────────

export async function PATCH(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse

  let rawBody: unknown
  try { rawBody = await req.json() } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = PatchBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid body', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const {
    instanceUrl,
    isauditenabled,
    auditretentionperiodv2,
    isuseraccessauditenabled,
    useraccessauditinginterval,
    auditsettings,
  } = parsed.data

  // Build the patch payload — only include fields that were provided.
  const payload: Record<string, unknown> = {}
  if (isauditenabled !== undefined)         payload.isauditenabled = isauditenabled
  if (auditretentionperiodv2 !== undefined)  payload.auditretentionperiodv2 = auditretentionperiodv2
  if (isuseraccessauditenabled !== undefined) payload.isuseraccessauditenabled = isuseraccessauditenabled
  if (useraccessauditinginterval !== undefined) payload.useraccessauditinginterval = useraccessauditinginterval
  if (auditsettings !== undefined) {
    payload.auditsettings =
      typeof auditsettings === 'string' ? auditsettings : JSON.stringify(auditsettings)
  }

  if (Object.keys(payload).length === 0) {
    return Response.json({ error: 'No fields to update' }, { status: 400 })
  }

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })

    const baseUrl = toBaseUrl(instanceUrl)
    const organizationId = await getOrganizationId(baseUrl, token)

    const res = await fetch(`${baseUrl}/organizations(${organizationId})`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'OData-Version': '4.0',
        'OData-MaxVersion': '4.0',
        'If-Match': '*',
      },
      body: JSON.stringify(payload),
    })

    if (!res.ok) {
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'DataverseOrganizationAuditSettingsUpdate',
        service: 'PowerPlatform',
        targetType: 'dataverseOrganization',
        targetId: organizationId,
        error: { statusCode: res.status },
        details: {
          upstreamApi: 'dataverse/organizations',
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          changedFields: Object.keys(payload),
        },
      })
      return toClientErrorResponse({ statusCode: res.status }, {
        fallback: 'Failed to update organization audit settings',
        extra: { status: res.status },
        logPrefix: 'audit-settings PATCH',
      })
    }

    // Changing audit configuration is itself a sensitive action: disabling
    // tenant auditing must leave a trace in the portal audit trail.
    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: 'DataverseOrganizationAuditSettingsUpdate',
      service: 'PowerPlatform',
      targetType: 'dataverseOrganization',
      targetId: organizationId,
      details: {
        upstreamApi: 'dataverse/organizations',
        actorRole: getRoleFromSession(session),
        responseStatus: res.status,
        changedFields: Object.keys(payload),
        auditEnabled: isauditenabled,
        userAccessAuditEnabled: isuseraccessauditenabled,
        retentionPeriodDays: auditretentionperiodv2,
      },
    })

    return Response.json({ updated: true, organizationId, fields: Object.keys(payload) })
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'DataverseOrganizationAuditSettingsUpdate',
      service: 'PowerPlatform',
      targetType: 'dataverseOrganization',
      error: e,
      details: {
        upstreamApi: 'dataverse/organizations',
        actorRole: getRoleFromSession(session),
        changedFields: Object.keys(payload),
      },
    })
    return toClientErrorResponse(e, {
      fallback: 'Failed to update organization audit settings',
      status: 500,
      logPrefix: 'audit-settings PATCH',
    })
  }
}
