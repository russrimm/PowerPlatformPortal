import type { NextRequest } from 'next/server'
// API route for Power Platform tenant settings
// Documentation: https://learn.microsoft.com/en-us/power-platform/admin/list-tenantsettings

import { requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getBapTokenForUser } from '@/lib/graphClient'
import { revalidateTag } from 'next/cache'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { PowerPlatformTenantSettingsBodySchema } from '@/lib/schemas/power-platform-writes'

const TENANT_SETTINGS_UPSTREAM = 'bap/scopes/admin/updateTenantSettings'
const TENANT_SETTINGS_OPERATION = 'PowerPlatformTenantSettingsUpdate'

export const runtime = 'nodejs';

const BAP_HOST = 'https://api.bap.microsoft.com'
const BAP_API_VERSION = '2021-04-01'
const CACHE_KEY = 'power-platform:tenant-settings'

// Key segment / leaf-value validation for PATCH payloads.
// Keys are dotted BAP paths like `powerPlatform.powerApps.disableShareWithEveryone`.
const KEY_SEGMENT_RE = /^[A-Za-z][A-Za-z0-9]*$/
const MAX_KEY_DEPTH = 4
const MAX_STRING_LEN = 256

interface TenantSettingsErrorResponse {
  error?: {
    message?: string
  }
  message?: string
}

/**
 * GET /api/power-platform/tenant-settings
 * Retrieves Power Platform tenant-level settings using Service Principal (app-only) authentication
 * Docs: https://learn.microsoft.com/en-us/power-platform/admin/list-tenantsettings
 */
export async function GET(_req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const result = await cache10min(scopeCacheKey(CACHE_KEY, session), async () => {
      const token = await getBapTokenForUser()

      const response = await fetch(
        `${BAP_HOST}/providers/Microsoft.BusinessAppPlatform/listtenantsettings?api-version=${BAP_API_VERSION}`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            'x-ms-client-request-id': crypto.randomUUID(),
          },
        }
      );
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Tenant settings fetch failed: ${errorText}`);
      }
      return await response.json();
    });
    return Response.json(result);
  } catch (error) {
    console.error('[Tenant Settings] GET error:', error);
    return toClientError(error, { fallback: 'Request failed', status: 500 });
  }
}

/**
 * PATCH /api/power-platform/tenant-settings
 *
 * Body: { updates: Array<{ key: string, value: boolean | number | string | null }> }
 *
 * Each `key` is a dotted BAP path (e.g. `powerPlatform.powerApps.disableShareWithEveryone`).
 * The endpoint composes a partial tenantSettingsDto and POSTs it to
 * `${BAP_HOST}/providers/Microsoft.BusinessAppPlatform/scopes/admin/updateTenantSettings`
 * (the same write endpoint used by the Terraform Power Platform provider).
 *
 * Requires the calling service principal to be registered as a Power App management
 * app (`New-PowerAppManagementApp -ApplicationId <client-id>`).
 */
export async function PATCH(_req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse

  const parsedBody = PowerPlatformTenantSettingsBodySchema.safeParse(await _req.json().catch(() => null))
  if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

  const rawUpdates = 'updates' in parsedBody.data
    ? parsedBody.data.updates
    : [parsedBody.data]

  // Validate each update and build the partial nested DTO.
  const payload: Record<string, unknown> = {}
  const appliedKeys: string[] = []
  for (const u of rawUpdates) {
    const key = u.key.trim()
    const segments = key.split('.')
    if (segments.length === 0 || segments.length > MAX_KEY_DEPTH) {
      return Response.json({ error: `Invalid key "${key}" (depth must be 1..${MAX_KEY_DEPTH})` }, { status: 400 })
    }
    if (!segments.every((s: string) => KEY_SEGMENT_RE.test(s))) {
      return Response.json({ error: `Invalid key "${key}" (segments must be alphanumeric)` }, { status: 400 })
    }

    const value = u.value
    const valueType = typeof value
    if (
      value !== null &&
      valueType !== 'boolean' &&
      valueType !== 'number' &&
      valueType !== 'string'
    ) {
      return Response.json({ error: `Unsupported value type for "${key}"` }, { status: 400 })
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      return Response.json({ error: `Invalid number for "${key}"` }, { status: 400 })
    }
    if (typeof value === 'string' && value.length > MAX_STRING_LEN) {
      return Response.json({ error: `Value for "${key}" exceeds ${MAX_STRING_LEN} chars` }, { status: 400 })
    }

    // Walk into `payload`, creating nested objects as needed.
    let cursor: Record<string, unknown> = payload
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]
      if (typeof cursor[seg] !== 'object' || cursor[seg] === null) {
        cursor[seg] = {}
      }
      cursor = cursor[seg] as Record<string, unknown>
    }
    cursor[segments[segments.length - 1]] = value
    appliedKeys.push(key)
  }

  try {
    const token = await getBapTokenForUser()
    const response = await fetch(
      `${BAP_HOST}/providers/Microsoft.BusinessAppPlatform/scopes/admin/updateTenantSettings?api-version=${BAP_API_VERSION}`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'x-ms-client-request-id': crypto.randomUUID(),
        },
        body: JSON.stringify(payload),
      }
    )

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[Tenant Settings] PATCH failed:', response.status, errorText)
      let parsed: TenantSettingsErrorResponse | null = null
      try { parsed = JSON.parse(errorText) as TenantSettingsErrorResponse } catch { /* not JSON */ }
      const message = parsed?.error?.message || parsed?.message || errorText || `Update failed with status ${response.status}`
      const status = response.status === 401 || response.status === 403 ? response.status : (response.status >= 400 && response.status < 500 ? response.status : 502)
      await logSensitiveActionFailure({
        request: _req,
        session,
        operation: TENANT_SETTINGS_OPERATION,
        service: 'PowerPlatform',
        targetType: 'powerPlatformTenant',
        error: { statusCode: response.status },
        details: {
          upstreamApi: TENANT_SETTINGS_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
          changedFields: appliedKeys,
        },
      })
      return Response.json({ error: message, status: response.status, appliedKeys }, { status })
    }

    const updated = await response.json().catch(() => null)
    // Invalidate the cached GET so the next read returns the new values.
    revalidateTag(CACHE_KEY, 'max')

    // These are tenant-wide governance switches (sharing, DLP, connector
    // policy). Record which settings changed; the values themselves stay out
    // of the audit record.
    await logSensitiveActionSuccess({
      request: _req,
      session,
      operation: TENANT_SETTINGS_OPERATION,
      service: 'PowerPlatform',
      targetType: 'powerPlatformTenant',
      details: {
        upstreamApi: TENANT_SETTINGS_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
        changedFields: appliedKeys,
        changedFieldsCount: appliedKeys.length,
      },
    })

    return Response.json({
      success: true,
      appliedKeys,
      data: updated,
    })
  } catch (error) {
    console.error('[Tenant Settings] PATCH error:', error)
    await logSensitiveActionFailure({
      request: _req,
      session,
      operation: TENANT_SETTINGS_OPERATION,
      service: 'PowerPlatform',
      targetType: 'powerPlatformTenant',
      error,
      details: {
        upstreamApi: TENANT_SETTINGS_UPSTREAM,
        actorRole: getRoleFromSession(session),
        changedFields: appliedKeys,
      },
    })
    return toClientError(error, { fallback: 'Request failed', status: 500 });
  }
}
