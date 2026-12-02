import { NextRequest, NextResponse } from 'next/server'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { GuardrailDeleteQuerySchema, GuardrailUpsertSchema } from '@/lib/schemas/payg-guardrails'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import {
  deleteGuardrail,
  getCreditImportOrThrow,
  listEvaluationsOrThrow,
  listGuardrailsOrThrow,
  resolveGuardrailTenantId,
  saveGuardrail,
} from '@/lib/power-platform/payg-guardrails/store'
import { requireAddonInstalled } from '@/lib/power-platform/payg-guardrails/addonGuard'
import type { PaygGuardrail } from '@/lib/power-platform/payg-guardrails/types'
import { isStoreUnavailableError, toStoreUnavailable } from '@/lib/storageHealth/unavailable'
import { storeUnavailableResponse } from '@/lib/storageHealth/unavailableResponse'

export const runtime = 'nodejs'

/**
 * Pay-as-you-go budget guardrails.
 *
 * GET    — every configured guardrail, plus recent evaluations and the state of
 *          the imported credit report. An unreadable store answers 503
 *          `storage_unavailable`; it is never returned as an empty list, which
 *          would read as "no guardrails are configured".
 * PUT    — create or replace one guardrail.
 * DELETE — remove one guardrail.
 *
 * Configuring a guardrail arms an automated action that can stop production
 * environments being billable, so writes require `portal.write`, CSRF, and are
 * recorded in the security audit trail.
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const tenantId = await resolveGuardrailTenantId()
    const policyId = new URL(request.url).searchParams.get('policyId')?.trim() || undefined

    const [guardrails, evaluations, creditImport] = await Promise.all([
      listGuardrailsOrThrow(tenantId).catch((error: unknown) => {
        throw toStoreUnavailable('governance-data', error)
      }),
      listEvaluationsOrThrow(tenantId, { policyId, limit: 25 }),
      getCreditImportOrThrow(tenantId),
    ])

    return NextResponse.json({
      guardrails: policyId ? guardrails.filter((g) => g.policyId === policyId) : guardrails,
      evaluations,
      // Summary only: the full per-environment breakdown is large and is served
      // by the credit-import route when the UI actually needs it.
      creditImport: creditImport
        ? {
            importedAt: creditImport.importedAt,
            importedBy: creditImport.importedBy,
            fileName: creditImport.fileName,
            periodStart: creditImport.periodStart,
            periodEnd: creditImport.periodEnd,
            rowCount: creditImport.rowCount,
            totals: creditImport.totals,
            environmentCount: creditImport.environments.length,
            unmappedHeaders: creditImport.unmappedHeaders,
          }
        : null,
    })
  } catch (error) {
    if (isStoreUnavailableError(error)) return storeUnavailableResponse(error, session)
    return toClientError(error, {
      fallback: 'Failed to load pay-as-you-go guardrails',
      logPrefix: 'PAYG Guardrails',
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
    operation: 'Configure Power Platform pay-as-you-go budget guardrail',
    service: 'PowerPlatform',
    targetType: 'billingPolicy',
  } as const

  try {
    const body = await request.json().catch(() => null)
    const parsed = GuardrailUpsertSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', issues: parsed.error.issues },
        { status: 400 }
      )
    }

    const tenantId = await resolveGuardrailTenantId()

    const notInstalled = await requireAddonInstalled(tenantId)
    if (notInstalled) return notInstalled

    const now = new Date().toISOString()

    const guardrail: PaygGuardrail = {
      ...parsed.data,
      tenantId,
      createdAt: now,
      updatedAt: now,
      updatedBy: session.user?.email ?? undefined,
    }

    await saveGuardrail(guardrail)

    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: guardrail.policyId,
      details: {
        enabled: guardrail.enabled,
        action: guardrail.action,
        thresholdPercent: guardrail.thresholdPercent,
        hasBudget: guardrail.budgetAmount !== undefined,
        hasCreditBudget: guardrail.creditBudget !== undefined,
        environmentCapCount: guardrail.environmentCaps?.length ?? 0,
      },
    })

    return NextResponse.json({ success: true, guardrail })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error })
    return toClientError(error, {
      fallback: 'Failed to save the guardrail',
      logPrefix: 'PAYG Guardrails',
    })
  }
}

export async function DELETE(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const auditBase = {
    request,
    session,
    operation: 'Remove Power Platform pay-as-you-go budget guardrail',
    service: 'PowerPlatform',
    targetType: 'billingPolicy',
  } as const

  try {
    const searchParams = new URL(request.url).searchParams
    const parsed = GuardrailDeleteQuerySchema.safeParse({
      policyId: searchParams.get('policyId') ?? undefined,
    })
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', issues: parsed.error.issues },
        { status: 400 }
      )
    }

    const { policyId } = parsed.data
    const tenantId = await resolveGuardrailTenantId()
    await deleteGuardrail(tenantId, policyId)

    await logSensitiveActionSuccess({ ...auditBase, targetId: policyId })

    return NextResponse.json({ success: true })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error })
    return toClientError(error, {
      fallback: 'Failed to remove the guardrail',
      logPrefix: 'PAYG Guardrails',
    })
  }
}
