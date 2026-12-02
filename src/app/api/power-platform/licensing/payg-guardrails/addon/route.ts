import { NextRequest, NextResponse } from 'next/server'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { AddonInstallSchema } from '@/lib/schemas/payg-guardrails'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { getAddonStateOrThrow, resolveGuardrailTenantId, setAddonInstalled } from '@/lib/power-platform/payg-guardrails/store'
import { isStoreUnavailableError } from '@/lib/storageHealth/unavailable'
import { storeUnavailableResponse } from '@/lib/storageHealth/unavailableResponse'

export const runtime = 'nodejs'

/**
 * Install state for the pay-as-you-go guardrails add-on.
 *
 * This is an optional add-on, not a core Portal 360 capability: nothing in
 * `payg-guardrails`, `payg-guardrails/evaluate`, or `payg-guardrails/credit-import`
 * will create, evaluate, or enforce a guardrail until a tenant admin installs
 * it here. Uninstalling immediately stops every guardrail for the tenant from
 * being enforced — including the scheduled sweep — without deleting saved
 * guardrail configuration, so reinstalling resumes rather than starting over.
 *
 * GET — current install state. An unreadable store answers 503
 *       `storage_unavailable`, not "not installed".
 * PUT — install or uninstall.
 */
export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const tenantId = await resolveGuardrailTenantId()
    const state = await getAddonStateOrThrow(tenantId)
    return NextResponse.json(state)
  } catch (error) {
    if (isStoreUnavailableError(error)) return storeUnavailableResponse(error, session)
    return toClientError(error, {
      fallback: 'Failed to load the guardrails add-on state',
      logPrefix: 'PAYG Guardrails Add-on',
    })
  }
}

export async function PUT(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const auditBase = {
    request,
    session,
    service: 'PowerPlatform',
    targetType: 'guardrailsAddon',
  } as const

  try {
    const body = await request.json().catch(() => null)
    const parsed = AddonInstallSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', issues: parsed.error.issues },
        { status: 400 }
      )
    }

    const tenantId = await resolveGuardrailTenantId()
    const actor = session.user?.email ?? undefined
    const state = await setAddonInstalled(tenantId, parsed.data.installed, actor)

    await logSensitiveActionSuccess({
      ...auditBase,
      operation: parsed.data.installed
        ? 'Install Power Platform pay-as-you-go guardrails add-on'
        : 'Uninstall Power Platform pay-as-you-go guardrails add-on',
      targetId: tenantId,
      details: { installed: state.installed },
    })

    return NextResponse.json({ success: true, addon: state })
  } catch (error) {
    await logSensitiveActionFailure({
      ...auditBase,
      operation: 'Change Power Platform pay-as-you-go guardrails add-on install state',
      error,
    })
    return toClientError(error, {
      fallback: 'Failed to change the guardrails add-on install state',
      logPrefix: 'PAYG Guardrails Add-on',
    })
  }
}
