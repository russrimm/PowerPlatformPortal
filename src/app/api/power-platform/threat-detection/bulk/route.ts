/**
 * Bulk Copilot Studio external threat detection (real-time protection) across
 * many Power Platform environments.
 *
 * GET  → Reads `properties.copilotSecurityWebhookSettings` for the environments
 *        named in `?environmentIds=`, so an admin can see which are already
 *        protected before changing anything.
 * POST → Applies one provider binding (Entra app ID + endpoint + fail mode) to
 *        every selected environment.
 *
 * The BAP admin environment API has no multi-environment write, so this route
 * fans out one PATCH per environment and reports every outcome — one failure
 * does not abort the batch.
 *
 * The single-environment equivalent lives at
 * `/api/power-platform/environments/[environmentId]/threat-detection`; both
 * share `@/lib/power-platform/threatDetection`.
 *
 * Docs (portal flow, Entra app + federated identity credential prerequisites):
 *   https://learn.microsoft.com/microsoft-copilot-studio/external-security-provider
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  DEFENDER_SECURITY_WEBHOOK_ENDPOINT,
  MAX_BULK_THREAT_DETECTION_ENVIRONMENTS,
  readThreatDetectionBulk,
  setThreatDetectionBulk,
  THREAT_DETECTION_UPSTREAM,
} from '@/lib/power-platform/threatDetection'
import { getRoleFromSession } from '@/lib/rbac'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { GUID_RE } from '@/lib/validators'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const OPERATION = 'PowerPlatformEnvironmentThreatDetectionBulkUpdate'

const environmentIdList = z
  // The default environment's ID is `Default-<tenantGuid>`, not a bare GUID, and
  // Copilot Studio agents commonly live there, so a GUID-only check would make
  // it impossible to protect.
  .array(PowerPlatformEnvironmentIdSchema)
  .min(1, 'Select at least one environment')
  .max(
    MAX_BULK_THREAT_DETECTION_ENVIRONMENTS,
    `Select at most ${MAX_BULK_THREAT_DETECTION_ENVIRONMENTS} environments per request`
  )
  .refine((ids) => new Set(ids).size === ids.length, 'environmentIds must not contain duplicates')

const BulkSchema = z
  .object({
    environmentIds: environmentIdList,
    enabled: z.boolean(),
    appId: z.string().trim().max(200).optional(),
    endpoint: z.string().trim().max(2048).optional(),
    failClose: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.enabled) return

    if (!value.appId || !GUID_RE.test(value.appId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['appId'],
        message: 'Microsoft Entra App ID must be a GUID when threat detection is enabled',
      })
    }

    let parsedEndpoint: URL | null = null
    try {
      parsedEndpoint = value.endpoint ? new URL(value.endpoint) : null
    } catch {
      parsedEndpoint = null
    }

    if (!parsedEndpoint || parsedEndpoint.protocol !== 'https:') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endpoint'],
        message: 'Endpoint link must be an https URL when threat detection is enabled',
      })
    }
  })

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const raw = new URL(req.url).searchParams.get('environmentIds') ?? ''
    const parsed = environmentIdList.safeParse(
      raw
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    )
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid environmentIds' },
        { status: 400 }
      )
    }

    const results = await readThreatDetectionBulk(parsed.data)
    return NextResponse.json({
      results,
      defenderEndpoint: DEFENDER_SECURITY_WEBHOOK_ENDPOINT,
      retrievedAt: new Date().toISOString(),
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to read threat detection settings',
      logPrefix: 'Threat Detection (bulk)',
    })
  }
}

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Changing external threat detection adds or removes a runtime security
  // control on every generative agent in each selected environment, so a
  // read-only role must not reach this handler.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrfDenied = requireCsrf(req)
  if (csrfDenied) return csrfDenied

  const parsed = BulkSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  const { environmentIds, enabled, appId, endpoint, failClose } = parsed.data

  const auditBase = {
    request: req,
    session,
    operation: OPERATION,
    service: 'PowerPlatform' as const,
    targetType: 'environmentThreatDetectionBatch',
    targetId: environmentIds.join(','),
  }
  const details = {
    upstreamApi: THREAT_DETECTION_UPSTREAM,
    actorRole: getRoleFromSession(session),
    environmentIds,
    requestedCount: environmentIds.length,
    threatDetectionEnabled: enabled,
    failClose: enabled ? (failClose ?? false) : false,
    securityWebhookAppId: enabled ? (appId ?? null) : null,
    securityWebhookEndpoint: enabled ? (endpoint ?? null) : null,
  }

  try {
    const results = await setThreatDetectionBulk(environmentIds, {
      enabled,
      appId,
      endpoint,
      failClose,
    })
    const succeeded = results.filter((result) => result.status === 'success').length
    const failed = results.length - succeeded
    const outcomeDetails = { ...details, affectedCount: succeeded, failedCount: failed }

    if (succeeded === 0) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: 207, message: `All ${failed} environment update(s) failed` },
        details: outcomeDetails,
      })
    } else {
      await logSensitiveActionSuccess({ ...auditBase, details: outcomeDetails })
    }

    return NextResponse.json({ results, succeeded, failed, appliedAt: new Date().toISOString() })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error, details })
    return toClientError(error, {
      fallback: 'Failed to save threat detection settings',
      logPrefix: 'Threat Detection (bulk)',
    })
  }
}
