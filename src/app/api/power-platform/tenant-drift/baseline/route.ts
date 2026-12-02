import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { UNAUTHORIZED_RESPONSE, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { validateCsrf } from '@/lib/csrf'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { captureDriftSnapshot } from '@/lib/power-platform/drift/collectors'
import {
  getDriftBaselineOrThrow,
  resolveDriftTenantId,
  saveDriftBaseline,
} from '@/lib/power-platform/drift/store'
import type { DriftBaseline } from '@/lib/power-platform/drift/types'
import { isStoreUnavailableError } from '@/lib/storageHealth/unavailable'
import { storeUnavailableResponse } from '@/lib/storageHealth/unavailableResponse'

/**
 * Baseline management for the Power Platform tenant drift report.
 *
 *   GET  — read the currently approved baseline (metadata only).
 *   POST — capture the live state and approve it as the new baseline.
 *
 * Approving a baseline resets every signal to "no drift", so it is a
 * privileged, audited mutation guarded by CSRF and `portal.write`.
 */

export const runtime = 'nodejs'
export const maxDuration = 120

const AUDIT_OPERATION = 'powerplatform.tenantDrift.baselineApprove'

const ApproveBaselineSchema = z.object({
  /** Operator note describing what this baseline represents. */
  label: z.string().trim().max(200).optional(),
})

export async function GET() {
  // Verify authentication FIRST.
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const tenantId = await resolveDriftTenantId()
    const baseline = await getDriftBaselineOrThrow(tenantId)

    if (!baseline) {
      return NextResponse.json({ hasBaseline: false })
    }

    // Metadata only — the full fact set is large and the report route already
    // returns everything the UI needs to render drift.
    return NextResponse.json({
      hasBaseline: true,
      approvedAt: baseline.approvedAt,
      approvedBy: baseline.approvedBy,
      label: baseline.label ?? null,
      capturedAt: baseline.capturedAt,
      signalCounts: baseline.signals.map((signal) => ({
        signal: signal.signal,
        status: signal.status,
        factCount: signal.facts.length,
      })),
    })
  } catch (error) {
    if (isStoreUnavailableError(error)) return storeUnavailableResponse(error, session)
    return toClientError(error, {
      fallback: 'Failed to read the drift baseline',
      logPrefix: 'Power Platform Drift Baseline',
    })
  }
}

export async function POST(request: NextRequest) {
  // Verify authentication FIRST.
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const auditBase = {
    request,
    session,
    operation: AUDIT_OPERATION,
    service: 'power-platform' as const,
    targetType: 'tenant_drift_baseline',
  }

  try {
    const body = await request.json().catch(() => ({}))
    const parsed = ApproveBaselineSchema.safeParse(body ?? {})
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const tenantId = await resolveDriftTenantId()
    const snapshot = await captureDriftSnapshot(tenantId)

    // Refuse to freeze a baseline built from failed collectors: it would record
    // "no facts" as intended state and then report every real fact as drift the
    // moment collection recovers.
    const collected = snapshot.signals.filter((signal) => signal.status === 'ok')
    if (collected.length === 0) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error('No signals collected'),
        details: { reason: 'no_signals_collected' },
      })
      return NextResponse.json(
        {
          error:
            'No drift signals could be collected, so a baseline was not saved. Check your Power Platform permissions and try again.',
        },
        { status: 409 }
      )
    }

    const approvedAt = new Date().toISOString()
    const approvedBy = session.user?.email ?? session.user?.name ?? 'unknown'

    const baseline: DriftBaseline = {
      ...snapshot,
      id: `baseline|${tenantId}`,
      approvedAt,
      approvedBy,
      label: parsed.data.label,
    }

    await saveDriftBaseline(baseline)

    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: tenantId,
      details: {
        approvedAt,
        signalsCollected: collected.length,
        signalsTotal: snapshot.signals.length,
        hasLabel: Boolean(parsed.data.label),
      },
    })

    return NextResponse.json({
      hasBaseline: true,
      approvedAt,
      approvedBy,
      label: baseline.label ?? null,
      capturedAt: baseline.capturedAt,
      signalsCollected: collected.length,
      signalsTotal: snapshot.signals.length,
    })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error })
    return toClientError(error, {
      fallback: 'Failed to approve the drift baseline',
      logPrefix: 'Power Platform Drift Baseline',
    })
  }
}
