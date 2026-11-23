/**
 * Copilot Studio external threat detection (real-time protection) for a single
 * Power Platform environment.
 *
 * GET   → Reads the environment's `properties.copilotSecurityWebhookSettings`.
 * PATCH → Writes that same block back through the BAP admin environment PATCH.
 *
 * Power Platform admin center exposes this under Security → Threat detection →
 * Additional threat detection. Microsoft documents the portal flow but not the
 * REST surface, so the shape below mirrors what the admin center itself sends:
 * a partial `properties.copilotSecurityWebhookSettings` object against the BAP
 * admin environment resource at api-version 2020-06-01.
 *
 * Docs (portal flow, Entra app + federated identity credential prerequisites):
 *   https://learn.microsoft.com/microsoft-copilot-studio/external-security-provider
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { getBapTokenForUser } from '@/lib/graphClient'
import { toClientError } from '@/lib/api-errors'
import {
  buildSecurityWebhookPayload,
  projectThreatDetectionSettings,
  threatDetectionEnvironmentUrl,
  THREAT_DETECTION_UPSTREAM,
  type RawSecurityWebhookSettings,
} from '@/lib/power-platform/threatDetection'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { GUID_RE } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UPSTREAM = THREAT_DETECTION_UPSTREAM
const OPERATION = 'PowerPlatformEnvironmentThreatDetectionUpdate'

const PatchSchema = z
  .object({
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

function environmentUrl(environmentId: string) {
  return threatDetectionEnvironmentUrl(environmentId)
}

function projectSettings(raw: RawSecurityWebhookSettings | null | undefined) {
  return projectThreatDetectionSettings(raw)
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ environmentId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { environmentId } = await ctx.params
    if (!environmentId || !PowerPlatformEnvironmentIdSchema.safeParse(environmentId).success) {
      return NextResponse.json({ error: 'Invalid environmentId' }, { status: 400 })
    }

    const token = await getBapTokenForUser()
    const response = await fetch(environmentUrl(environmentId), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'x-ms-client-request-id': crypto.randomUUID(),
      },
      cache: 'no-store',
    })

    if (!response.ok) {
      const body = await response.text()
      logger.warn(
        '[Threat Detection] GET upstream returned %d: %s',
        response.status,
        body.slice(0, 500)
      )
      return NextResponse.json(
        { error: 'Failed to read threat detection settings' },
        { status: response.status }
      )
    }

    const json = (await response.json()) as {
      properties?: { copilotSecurityWebhookSettings?: RawSecurityWebhookSettings }
    }

    return NextResponse.json({
      ...projectSettings(json?.properties?.copilotSecurityWebhookSettings),
      retrievedAt: new Date().toISOString(),
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to read threat detection settings',
      logPrefix: 'Threat Detection',
    })
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ environmentId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Turning external threat detection off removes a runtime security control on
  // every generative agent in the environment, so a read-only role must not
  // reach this handler.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(req)
  if (!csrf.ok) {
    return NextResponse.json(
      { error: 'CSRF validation failed', reason: csrf.reason },
      { status: 403 }
    )
  }

  let auditEnvironmentId = ''

  try {
    const { environmentId } = await ctx.params
    auditEnvironmentId = environmentId
    if (!environmentId || !PowerPlatformEnvironmentIdSchema.safeParse(environmentId).success) {
      return NextResponse.json({ error: 'Invalid environmentId' }, { status: 400 })
    }

    const parsed = PatchSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const { enabled, appId, endpoint, failClose } = parsed.data

    // Disabling clears the provider binding so a later re-enable cannot silently
    // reuse a stale app registration or endpoint.
    const settings = buildSecurityWebhookPayload({ enabled, appId, endpoint, failClose })

    const auditBase = {
      request: req,
      session,
      operation: OPERATION,
      service: 'PowerPlatform' as const,
      targetType: 'environment',
      targetId: auditEnvironmentId,
    }
    const auditDetails = {
      upstreamApi: UPSTREAM,
      actorRole: getRoleFromSession(session),
      threatDetectionEnabled: enabled,
      failClose: settings.securityWebhookIsFailClose,
      securityWebhookAppId: settings.securityWebhookAppId || null,
    }

    const token = await getBapTokenForUser()
    const response = await fetch(environmentUrl(environmentId), {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'x-ms-client-request-id': crypto.randomUUID(),
      },
      body: JSON.stringify({ properties: { copilotSecurityWebhookSettings: settings } }),
    })

    const text = await response.text()

    if (!response.ok) {
      logger.warn(
        '[Threat Detection] PATCH upstream returned %d: %s',
        response.status,
        text.slice(0, 500)
      )
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { ...auditDetails, upstreamStatus: response.status },
      })

      // The upstream validates the Entra app, its federated identity credential
      // and the provider endpoint, and returns the reason in the body. Surface
      // it verbatim: it is what tells the admin which of the three is wrong, and
      // it describes the admin's own configuration rather than portal internals.
      return NextResponse.json(
        {
          error: 'Failed to save threat detection settings',
          upstreamStatus: response.status,
          upstreamMessage: text.slice(0, 2000) || null,
        },
        { status: response.status }
      )
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    return NextResponse.json({
      ...projectSettings(settings),
      appliedAt: new Date().toISOString(),
    })
  } catch (error) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: OPERATION,
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: auditEnvironmentId,
      error,
      details: { upstreamApi: UPSTREAM, actorRole: getRoleFromSession(session) },
    })
    return toClientError(error, {
      fallback: 'Failed to save threat detection settings',
      logPrefix: 'Threat Detection',
    })
  }
}
