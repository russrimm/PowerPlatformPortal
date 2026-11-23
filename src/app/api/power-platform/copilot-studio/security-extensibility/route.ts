// API route for enabling Microsoft Defender protection for Copilot Studio agents.
//
// Calls the environment-scoped Copilot Studio (Power Virtual Agents) security
// extensibility endpoint:
//   POST https://{envApiHost}/powervirtualagents/api/securityExtensibility/test?api-version=2022-03-01-preview
//   { "endpoint": "<fixed Defender endpoint>", "appId": "<Entra app registration GUID>" }
//
// The endpoint value is fixed server-side and is never accepted from the client.

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, createErrorResponse, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { validateCsrf } from '@/lib/csrf'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { buildEnvApiHost } from '@/lib/power-platform/env-host'
import { trackPortalActivity } from '@/lib/activity-telemetry'
import { randomUUID } from 'crypto'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const runtime = 'nodejs'

const DEFENDER_ENDPOINT = 'https://mcsaiagents.security.core.microsoft/v1/protection'
const API_VERSION = '2022-03-01-preview'

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const RequestSchema = z.object({
  environmentId: z.string().trim().regex(GUID, 'environmentId must be a GUID'),
  appId: z.string().trim().regex(GUID, 'appId must be a GUID'),
})

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) {
    trackPortalActivity(req, {
      action: 'copilot_studio_defender_enable',
      area: 'power_platform',
      outcome: 'unauthorized',
      statusCode: 401,
    })
    return UNAUTHORIZED_RESPONSE()
  }

  // Enabling Defender protection changes the environment's security posture, so it needs the write permission.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(req)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const parsed = RequestSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    trackPortalActivity(
      req,
      {
        action: 'copilot_studio_defender_enable',
        area: 'power_platform',
        outcome: 'validation_error',
        statusCode: 400,
        details: 'Invalid request body',
      },
      session
    )
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const { environmentId, appId } = parsed.data

  let envApiHost: string
  try {
    envApiHost = buildEnvApiHost(environmentId)
  } catch (err) {
    return toClientError(err, { fallback: 'Invalid environmentId', status: 400, logPrefix: 'Security Extensibility' })
  }

  try {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })

    if (!ppToken) {
      return NextResponse.json(
        { error: 'Failed to acquire Power Platform token', requiresAuth: true },
        { status: 401 }
      )
    }

    const correlationId = randomUUID()
    const url =
      `https://${envApiHost}/powervirtualagents/api/securityExtensibility/test` +
      `?api-version=${API_VERSION}`

    const upstream = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ppToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'x-ms-client-request-id': correlationId,
        'x-ms-correlation-id': correlationId,
      },
      body: JSON.stringify({ endpoint: DEFENDER_ENDPOINT, appId }),
    })

    const responseText = await upstream.text().catch(() => '')

    if (!upstream.ok) {
      trackPortalActivity(
        req,
        {
          action: 'copilot_studio_defender_enable',
          area: 'power_platform',
          outcome: 'failure',
          statusCode: upstream.status,
          resourceType: 'environment',
          resourceId: environmentId,
          details: `Upstream error enabling Defender protection: ${upstream.status}`,
        },
        session
      )

      if (upstream.status === 401 || upstream.status === 403) {
        // The upstream body is not forwarded: it can carry tenant and environment detail.
        return NextResponse.json(
          {
            error:
              'Permission denied. Ensure you have Power Platform Admin or Environment Admin rights on this environment.',
            requiresAuth: upstream.status === 401,
          },
          { status: upstream.status }
        )
      }

      return createErrorResponse(
        'Failed to enable Defender for Copilot Studio agents',
        upstream.status,
        responseText
      )
    }

    trackPortalActivity(
      req,
      {
        action: 'copilot_studio_defender_enable',
        area: 'power_platform',
        outcome: 'success',
        statusCode: 200,
        resourceType: 'environment',
        resourceId: environmentId,
      },
      session
    )

    const contentType = upstream.headers.get('content-type') || ''
    let data: unknown = null
    if (responseText) {
      data = contentType.includes('application/json')
        ? JSON.parse(responseText)
        : { raw: responseText }
    }

    return NextResponse.json({
      success: true,
      environmentId,
      endpoint: DEFENDER_ENDPOINT,
      correlationId,
      data,
    })
  } catch (err) {
    console.error('[copilot-studio-security-extensibility] Error:', err)
    trackPortalActivity(
      req,
      {
        action: 'copilot_studio_defender_enable',
        area: 'power_platform',
        outcome: 'failure',
        statusCode: 500,
        resourceType: 'environment',
        resourceId: environmentId,
        details: 'Unknown server error',
      },
      session
    )
    return createErrorResponse(
      'Unexpected error enabling Defender for Copilot Studio agents',
      500,
      err
    )
  }
}
