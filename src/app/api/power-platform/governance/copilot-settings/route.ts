/**
 * GET  → Returns a filtered view of Power Platform tenant settings limited to
 *        Copilot / generative-AI governance toggles, with metadata so a UI can
 *        render them without hard-coding every key.
 * PATCH → Applies a partial update to those same toggles. Only paths listed in
 *        the registry are accepted; everything else is rejected.
 *
 * Read endpoint:  POST .../listtenantsettings                 (returns the document)
 * Write endpoint: POST .../scopes/admin/updateTenantSettings   (accepts a partial document)
 *
 * The write path was previously `/providers/Microsoft.BusinessAppPlatform/updatetenantsettings`
 * (no `scopes/admin`), which BAP does not expose, so every Apply failed.
 *
 * Docs:
 *   https://learn.microsoft.com/en-us/power-platform/admin/list-tenantsettings
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

import { requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { getBapTokenForUser } from '@/lib/graphClient'
import { logger } from '@/lib/logger'
import {
  COPILOT_GOVERNANCE_SETTINGS,
  COPILOT_GOVERNANCE_PATHS,
  getByPath,
  setByPath,
  type CopilotSettingDescriptor,
} from '@/lib/copilotGovernanceKeys'

export const runtime = 'nodejs'

const BAP_BASE = 'https://api.bap.microsoft.com'
const API_VERSION = '2021-04-01'
const COPILOT_SETTINGS_UPSTREAM = 'Power Platform BAP /providers/Microsoft.BusinessAppPlatform/scopes/admin/updateTenantSettings'
const COPILOT_SETTINGS_OPERATION = 'PowerPlatformCopilotGovernanceSettingsUpdate'

const PatchBodySchema = z.object({
  updates: z
    .array(
      z.object({
        path: z.string().min(1),
        value: z.boolean(),
      })
    )
    .min(1)
    .max(COPILOT_GOVERNANCE_SETTINGS.length),
})

type TenantSettings = Record<string, unknown>

async function fetchTenantSettings(): Promise<TenantSettings> {
  const token = await getBapTokenForUser()
  const res = await fetch(
    `${BAP_BASE}/providers/Microsoft.BusinessAppPlatform/listtenantsettings?api-version=${API_VERSION}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'x-ms-client-request-id': crypto.randomUUID(),
      },
    }
  )
  if (!res.ok) {
    // The upstream body can carry tenant identifiers and is never shown to the browser.
    await res.body?.cancel().catch(() => undefined)
    throw new BapReadError(res.status)
  }
  return (await res.json()) as TenantSettings
}

async function postTenantSettings(payload: TenantSettings): Promise<void> {
  const token = await getBapTokenForUser()
  const res = await fetch(
    `${BAP_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/updateTenantSettings?api-version=${API_VERSION}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'x-ms-client-request-id': crypto.randomUUID(),
      },
      body: JSON.stringify(payload),
    }
  )
  if (!res.ok) {
    // The upstream body is kept out of the error: it can carry tenant
    // identifiers and is never shown to the browser.
    await res.body?.cancel().catch(() => undefined)
    throw new BapUpdateError(res.status)
  }
  await res.body?.cancel().catch(() => undefined)
}

/** updateTenantSettings rejected the request; carries only the HTTP status. */
class BapUpdateError extends Error {
  constructor(readonly status: number) {
    super(`updateTenantSettings failed (${status})`)
    this.name = 'BapUpdateError'
  }
}

/** listtenantsettings rejected the request; carries only the HTTP status. */
class BapReadError extends Error {
  constructor(readonly status: number) {
    super(`listtenantsettings failed (${status})`)
    this.name = 'BapReadError'
  }
}

/** Builds the partial tenantSettings DTO containing only the requested changes. */
function buildPartialUpdate(updates: ReadonlyArray<{ path: string; value: boolean }>): TenantSettings {
  let payload: Record<string, unknown> = {}
  for (const update of updates) payload = setByPath(payload, update.path, update.value)
  return payload
}

/**
 * A denial is returned as 403, never 401: a Power Platform 401 does not mean the
 * portal session expired, and the browser fetcher would treat it that way.
 */
function bapReadFailureResponse(status: number): NextResponse {
  if (status === 401 || status === 403) {
    return NextResponse.json(
      {
        error: 'Power Platform denied reading tenant settings. Reading them requires the Power Platform Administrator or Global Administrator role.',
        upstreamStatus: status,
      },
      { status: 403 },
    )
  }
  if (status === 429) {
    return NextResponse.json(
      { error: 'Power Platform is throttling tenant settings requests. Wait a moment and try again.', upstreamStatus: status },
      { status: 429 },
    )
  }
  return NextResponse.json(
    { error: 'Power Platform could not return the tenant settings. Try again later.', upstreamStatus: status },
    { status: 502 },
  )
}

function bapUpdateFailureResponse(status: number): NextResponse {
  if (status === 401 || status === 403) {
    return NextResponse.json(
      {
        error: 'Power Platform denied the update. Changing tenant settings requires the Power Platform Administrator or Global Administrator role.',
        upstreamStatus: status,
      },
      { status: 403 },
    )
  }
  if (status === 429) {
    return NextResponse.json(
      { error: 'Power Platform is throttling tenant settings updates. Wait a moment and try again.', upstreamStatus: status },
      { status: 429 },
    )
  }
  if (status >= 400 && status < 500) {
    return NextResponse.json(
      { error: 'Power Platform rejected the tenant settings update.', upstreamStatus: status },
      { status: 400 },
    )
  }
  return NextResponse.json(
    { error: 'Power Platform could not apply the tenant settings update. Try again later.', upstreamStatus: status },
    { status: 502 },
  )
}

function projectSettings(settings: TenantSettings) {
  return COPILOT_GOVERNANCE_SETTINGS.map((descriptor: CopilotSettingDescriptor) => {
    const raw = getByPath(settings, descriptor.path)
    const value =
      typeof raw === 'boolean' ? raw : descriptor.defaultValue
    return {
      path: descriptor.path,
      label: descriptor.label,
      description: descriptor.description,
      category: descriptor.category,
      type: descriptor.type,
      defaultValue: descriptor.defaultValue,
      enabledMeansDisabled: descriptor.enabledMeansDisabled,
      value,
      isDefault: typeof raw !== 'boolean',
    }
  })
}

function getUnconfirmedPaths(settings: TenantSettings, updates: ReadonlyArray<{ path: string; value: boolean }>): string[] {
  return updates
    .filter((update) => getByPath(settings, update.path) !== update.value)
    .map((update) => update.path)
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const settings = await fetchTenantSettings()
    return NextResponse.json({
      settings: projectSettings(settings),
      retrievedAt: new Date().toISOString(),
    })
  } catch (error) {
    logger.error('[copilot-settings] GET error', { status: error instanceof BapReadError ? error.status : undefined })
    if (error instanceof BapReadError) return bapReadFailureResponse(error.status)
    return toClientError(error, { fallback: "Failed to read tenant settings", status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed', reason: csrf.reason }, { status: 403 })
  }

  const rawBody = await request.json().catch(() => null)
  const parsed = PatchBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  // Reject any path not in the registry.
  const rejected = parsed.data.updates.filter((u) => !COPILOT_GOVERNANCE_PATHS.has(u.path))
  if (rejected.length > 0) {
    return NextResponse.json(
      {
        error: 'One or more settings are not part of the Copilot governance registry',
        rejected: rejected.map((u) => u.path),
      },
      { status: 400 }
    )
  }

  const updates = parsed.data.updates

  try {
    // Send only the changed keys, as the Power Platform admin PowerShell module
    // and Terraform provider do. Echoing the whole listtenantsettings document
    // back would also resubmit settings this page does not own.
    await postTenantSettings(buildPartialUpdate(updates))
  } catch (error) {
    logger.error('[copilot-settings] PATCH error', { status: error instanceof BapUpdateError ? error.status : undefined })
    await logSensitiveActionFailure({
      request,
      session,
      operation: COPILOT_SETTINGS_OPERATION,
      service: 'PowerPlatform',
      targetType: 'tenantSettings',
      targetId: 'copilot-governance',
      error: error instanceof BapUpdateError ? { statusCode: error.status } : error,
      details: {
        upstreamApi: COPILOT_SETTINGS_UPSTREAM,
        actorRole: getRoleFromSession(session),
        changedFields: updates.map((u) => u.path),
      },
    })
    if (error instanceof BapUpdateError) return bapUpdateFailureResponse(error.status)
    return toClientError(error, { fallback: 'Failed to update tenant settings', status: 500 })
  }

  // These are tenant-wide Copilot governance switches. Every setting in the
  // registry is a boolean, and the paths are a fixed allowlist rather than
  // free text, so the changed paths are safe to record and are the only thing
  // that identifies which control moved.
  await logSensitiveActionSuccess({
    request,
    session,
    operation: COPILOT_SETTINGS_OPERATION,
    service: 'PowerPlatform',
    targetType: 'tenantSettings',
    targetId: 'copilot-governance',
    details: {
      upstreamApi: COPILOT_SETTINGS_UPSTREAM,
      actorRole: getRoleFromSession(session),
      changedFields: updates.map((u) => u.path),
      changedFieldsCount: updates.length,
    },
  })

  const appliedAt = new Date().toISOString()
  try {
    const settings = await fetchTenantSettings()
    const unconfirmedPaths = getUnconfirmedPaths(settings, updates)
    return NextResponse.json({
      settings: projectSettings(settings),
      appliedAt,
      retrievedAt: new Date().toISOString(),
      unconfirmedPaths,
    })
  } catch (error) {
    // The update succeeded; a failed confirmation read must not make it look
    // like a failure and invite a duplicate submission.
    logger.warn('[copilot-settings] confirmation read failed after update', {
      name: error instanceof Error ? error.name : typeof error,
    })
    const updatedPaths = updates.map((u) => u.path)
    return NextResponse.json({
      appliedAt,
      appliedPaths: updatedPaths,
      unconfirmedPaths: updatedPaths,
      confirmationFailed: true,
    })
  }
}
