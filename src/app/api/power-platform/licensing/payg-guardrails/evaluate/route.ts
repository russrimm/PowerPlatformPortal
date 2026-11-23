import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'

import { requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { GuardrailEvaluateSchema, ScheduledGuardrailEvaluateSchema } from '@/lib/schemas/payg-guardrails'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { evaluateGuardrails } from '@/lib/power-platform/payg-guardrails/evaluate'
import { resolveGuardrailTenantId } from '@/lib/power-platform/payg-guardrails/store'
import { requireAddonInstalled } from '@/lib/power-platform/payg-guardrails/addonGuard'
import type { GuardrailTokens } from '@/lib/power-platform/payg-guardrails/evaluate'

export const runtime = 'nodejs'

/**
 * Evaluate pay-as-you-go budget guardrails and enforce any breach.
 *
 * ## Why this route is hybrid (`H`) rather than user-triggered (`U`)
 *
 * The whole point of the guardrail is that it fires without a human present —
 * the reference design exists precisely because "someone gets an email" is not
 * a control. A scheduled sweep therefore has no signed-in user and cannot use a
 * delegated (OBO) token.
 *
 * So the route serves two callers and picks its token mode from which one it
 * is:
 *
 * - **Admin session** → delegated tokens. The unlink is attributable to that
 *   admin in both the Portal 360 audit trail and the Entra sign-in logs. This
 *   is the path the UI uses, including for dry runs. The body must carry an
 *   explicit boolean `dryRun`; omitting it returns 400 before any token work.
 * - **`PORTAL360_CRON_SECRET`** → app-only tokens, because there is no user to
 *   delegate as. This is a category-3 background job under
 *   `docs/APP-ONLY-JOBS.md`; the audit record carries `appOnly: true` so the
 *   action is never mistaken for a person's. Its documented `{}` body enforces.
 *
 * A scheduled run cannot be triggered by a browser: it requires the shared
 * secret, which the UI never holds.
 */

/** Constant-time comparison of the configured cron secret against the request. */
function isCronAuthorized(request: NextRequest): boolean {
  const configured = process.env.PORTAL360_CRON_SECRET?.trim()
  if (!configured) return false

  const headerSecret = request.headers.get('x-portal360-cron-secret')?.trim()
  const auth = request.headers.get('authorization')?.trim()
  const bearer = auth?.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : null
  const provided = headerSecret || bearer
  if (!provided) return false

  const a = Buffer.from(configured)
  const b = Buffer.from(provided)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

/** Delegated tokens for an interactive admin. Attributable to that admin. */
async function getDelegatedTokens(): Promise<GuardrailTokens> {
  const { getServerTokens } = await import('@/lib/getServerToken')
  const { accessToken, idToken, refreshToken } = await getServerTokens()

  const [azure, powerPlatform] = await Promise.all([
    (async () => {
      try {
        const { getAzureManagementToken } = await import('@/lib/azureToken')
        return await getAzureManagementToken({ userAccessToken: accessToken, refreshToken })
      } catch (err) {
        console.error('[PAYG Guardrail] Delegated Azure token unavailable:', err)
        return null
      }
    })(),
    (async () => {
      try {
        const { getPowerPlatformDelegatedToken } = await import('@/lib/ppToken')
        return await getPowerPlatformDelegatedToken({
          userAccessToken: accessToken,
          userIdToken: idToken,
          refreshToken,
        })
      } catch (err) {
        console.error('[PAYG Guardrail] Delegated Power Platform token unavailable:', err)
        return null
      }
    })(),
  ])

  return { azure, powerPlatform }
}

/**
 * App-only tokens for the scheduled sweep.
 *
 * APP_ONLY_JUSTIFICATION: budget enforcement must run on a timer with no
 * signed-in user; see docs/APP-ONLY-JOBS.md (category 3).
 */
async function getScheduledTokens(): Promise<GuardrailTokens> {
  const [azure, powerPlatform] = await Promise.all([
    (async () => {
      try {
        const { getAzureServicePrincipalToken } = await import('@/lib/azureToken')
        return await getAzureServicePrincipalToken()
      } catch (err) {
        console.error('[PAYG Guardrail] App-only Azure token unavailable:', err)
        return null
      }
    })(),
    (async () => {
      try {
        const { getPowerPlatformClientCredentialsToken } = await import('@/lib/powerPlatformAuth')
        return await getPowerPlatformClientCredentialsToken()
      } catch (err) {
        console.error('[PAYG Guardrail] App-only Power Platform token unavailable:', err)
        return null
      }
    })(),
  ])

  return { azure, powerPlatform }
}

function invalidRequestResponse() {
  return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readJsonObjectBody(request: NextRequest): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false }
> {
  const rawBody = await request.text()
  if (rawBody.trim().length === 0) {
    return { ok: true, body: {} }
  }

  let parsedBody: unknown
  try {
    parsedBody = JSON.parse(rawBody)
  } catch {
    return { ok: false }
  }

  if (!isJsonObject(parsedBody)) {
    return { ok: false }
  }

  return { ok: true, body: parsedBody }
}

export async function POST(request: NextRequest) {
  const scheduled = isCronAuthorized(request)

  // An interactive caller must be an authenticated admin with write rights and
  // a valid CSRF token. The scheduled caller proved itself with the shared
  // secret and is not a browser, so CSRF does not apply to it.
  let session = null
  if (!scheduled) {
    session = await verifyAuth()
    if (!session) {
      return NextResponse.json(
        {
          error: 'Unauthorized',
          message: 'Sign in, or call with a valid PORTAL360_CRON_SECRET.',
        },
        { status: 401 }
      )
    }

    const denied = requirePermission(session, 'portal.write')
    if (denied) return denied

    const csrfDenied = requireCsrf(request)
    if (csrfDenied) return csrfDenied
  }

  try {
    const decodedBody = await readJsonObjectBody(request)
    if (!decodedBody.ok) return invalidRequestResponse()

    // Interactive callers must choose preview or enforcement explicitly. Only
    // the scheduler keeps its documented `{}` contract, which enforces.
    const parsed = scheduled
      ? ScheduledGuardrailEvaluateSchema.safeParse(decodedBody.body)
      : GuardrailEvaluateSchema.safeParse(decodedBody.body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', issues: parsed.error.issues },
        { status: 400 }
      )
    }

    const { policyId } = parsed.data
    const dryRun = parsed.data.dryRun === true

    const tenantId = await resolveGuardrailTenantId()

    // The add-on gate applies to both callers: a scheduled sweep for a tenant
    // that never installed the add-on must be an inert no-op, not a run that
    // silently evaluates guardrails no admin asked to have enforced.
    const notInstalled = await requireAddonInstalled(tenantId)
    if (notInstalled) return notInstalled

    const tokens = scheduled ? await getScheduledTokens() : await getDelegatedTokens()

    if (!tokens.powerPlatform) {
      // Without this token nothing can be listed or unlinked, so failing loudly
      // beats returning a clean run that silently enforced nothing.
      return NextResponse.json(
        {
          error: scheduled
            ? 'Could not acquire an app-only Power Platform token for the scheduled run'
            : 'Could not acquire a Power Platform token. Sign out and sign back in.',
        },
        { status: scheduled ? 500 : 401 }
      )
    }

    const run = await evaluateGuardrails({
      tenantId,
      tokens,
      policyId,
      dryRun,
      trigger: scheduled ? 'scheduled' : 'manual',
      triggeredBy: scheduled ? undefined : (session?.user?.email ?? undefined),
    })

    if (run.unlinked > 0) {
      logger.warn(
        '[PAYG Guardrail] %s run unlinked %d environment(s) across %d policy/policies',
        scheduled ? 'Scheduled' : 'Manual',
        run.unlinked,
        run.breached
      )
    }

    // Audit only the interactive path here; the scheduled path has no session
    // to attribute, and each individual unlink is already recorded on the
    // persisted evaluation record.
    if (session) {
      await logSensitiveActionSuccess({
        request,
        session,
        operation: dryRun
          ? 'Preview Power Platform pay-as-you-go guardrail enforcement'
          : 'Evaluate and enforce Power Platform pay-as-you-go guardrails',
        service: 'PowerPlatform',
        targetType: 'billingPolicy',
        targetId: policyId,
        details: {
          dryRun,
          evaluated: run.evaluated,
          breached: run.breached,
          unlinked: run.unlinked,
        },
      })
    }

    return NextResponse.json(run)
  } catch (error) {
    if (session) {
      await logSensitiveActionFailure({
        request,
        session,
        operation: 'Evaluate Power Platform pay-as-you-go guardrails',
        service: 'PowerPlatform',
        targetType: 'billingPolicy',
        error,
      })
    }
    return toClientError(error, {
      fallback: 'Guardrail evaluation failed',
      logPrefix: 'PAYG Guardrail',
    })
  }
}

/** GET returns 405 so a misconfigured scheduler with the wrong verb fails loudly. */
export async function GET() {
  return NextResponse.json({ error: 'Use POST' }, { status: 405 })
}
