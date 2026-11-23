import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { createErrorResponse, UNAUTHORIZED_RESPONSE, verifyAuth, requirePermission } from '@/lib/api-auth'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { cache10min } from '@/lib/cache'
import { GUID_RE } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { toClientError } from '@/lib/api-errors'

const POWER_PLATFORM_API_BASE = 'https://api.powerplatform.com'
const API_VERSION = '2022-03-01-preview'
const CSP_UPSTREAM = 'Power Platform /environmentmanagement/environments/{environmentId}/settings'
const CSP_UPDATE_OPERATION = 'PowerPlatformEnvironmentCspUpdate'

function buildSettingsUrl(environmentId: string, withSelect: boolean) {
  const encodedEnv = encodeURIComponent(environmentId)
  const base = `${POWER_PLATFORM_API_BASE}/environmentmanagement/environments/${encodedEnv}/settings`
  const params = new URLSearchParams({ 'api-version': API_VERSION })

  if (withSelect) {
    params.set(
      '$select',
      'PowerApps_CSPReportingEndpoint,PowerApps_CSPEnabledCodeApps,PowerApps_CSPConfigCodeApps'
    )
  }

  return `${base}?${params.toString()}`
}

type SettingsResponse = {
  objectResult?: Array<Record<string, unknown>>
} & Record<string, unknown>

function extractFirstResult(json: SettingsResponse): Record<string, unknown> | null {
  const first = Array.isArray(json?.objectResult) ? json.objectResult[0] : null
  if (first && typeof first === 'object') return first as Record<string, unknown>
  return null
}

const PatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    reportingEndpoint: z.string().url().nullable().optional(),
    configCodeApps: z.string().nullable().optional(),
  })
  .strict()

export async function GET(req: NextRequest, ctx: { params: Promise<{ environmentId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { environmentId } = await ctx.params
    if (!environmentId || !GUID_RE.test(environmentId)) {
      return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
    }

    const token = await getPowerPlatformTokenForUser()
    const url = buildSettingsUrl(environmentId, true)

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    })

    if (!response.ok) {
      const text = await response.text()
      return createErrorResponse('Failed to fetch CSP settings', response.status, text)
    }

    const json = (await response.json()) as SettingsResponse
    const data = extractFirstResult(json)

    const enabled = data?.PowerApps_CSPEnabledCodeApps
    const reportingEndpoint = data?.PowerApps_CSPReportingEndpoint
    const configCodeApps = data?.PowerApps_CSPConfigCodeApps

    return NextResponse.json({
      enabled: typeof enabled === 'boolean' ? enabled : null,
      reportingEndpoint: typeof reportingEndpoint === 'string' ? reportingEndpoint : null,
      configCodeApps: typeof configCodeApps === 'string' ? configCodeApps : null,
      raw: process.env.NODE_ENV === 'production' ? undefined : data,
    })
  } catch (error) {
    return toClientError(error, { fallback: 'Unexpected error fetching CSP settings', status: 500, logPrefix: 'PP CSP settings' })
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ environmentId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Content Security Policy for code apps is a security control, so turning it
  // off must not be reachable by a read-only role.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let auditEnvironmentId = ''

  try {
    const { environmentId } = await ctx.params
    auditEnvironmentId = environmentId
    if (!environmentId || !GUID_RE.test(environmentId)) {
      return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
    }

    const parsed = PatchSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const { enabled, reportingEndpoint, configCodeApps } = parsed.data

    const payload: Record<string, unknown> = {}

    if ('enabled' in parsed.data) {
      payload.PowerApps_CSPEnabledCodeApps = enabled
    }

    if ('reportingEndpoint' in parsed.data) {
      payload.PowerApps_CSPReportingEndpoint = reportingEndpoint ?? null
    }

    if ('configCodeApps' in parsed.data) {
      if (configCodeApps == null) {
        payload.PowerApps_CSPConfigCodeApps = null
      } else {
        // Validate it's valid JSON (stringified object) and normalize to compact JSON.
        let normalized: string
        try {
          const obj = JSON.parse(configCodeApps)
          if (obj == null || typeof obj !== 'object' || Array.isArray(obj)) {
            return NextResponse.json(
              { error: 'configCodeApps must be a JSON object' },
              { status: 400 }
            )
          }
          normalized = JSON.stringify(obj)
        } catch {
          return NextResponse.json({ error: 'configCodeApps must be valid JSON' }, { status: 400 })
        }
        payload.PowerApps_CSPConfigCodeApps = normalized
      }
    }

    if (Object.keys(payload).length === 0) {
      return NextResponse.json({ error: 'No fields to update' }, { status: 400 })
    }

    const token = await getPowerPlatformTokenForUser()
    const url = buildSettingsUrl(environmentId, false)

    const response = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    })

    if (!response.ok) {
      const text = await response.text()
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: CSP_UPDATE_OPERATION,
        service: 'PowerPlatform',
        targetType: 'environment',
        targetId: auditEnvironmentId,
        error: { statusCode: response.status },
        details: {
          upstreamApi: CSP_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
          changedFields: Object.keys(payload),
        },
      })
      return createErrorResponse('Failed to update CSP settings', response.status, text)
    }

    // CSP is what constrains where a code app may load script from and where it
    // reports violations. `cspEnabled` is recorded by value because "who turned
    // the content security policy off" is the event worth having.
    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: CSP_UPDATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: auditEnvironmentId,
      details: {
        upstreamApi: CSP_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
        changedFields: Object.keys(payload),
        ...('enabled' in parsed.data ? { cspEnabled: enabled } : {}),
      },
    })

    // Some endpoints return empty body; guard parse.
    const text = await response.text()
    if (!text) return NextResponse.json({ ok: true })

    try {
      return NextResponse.json({ ok: true, upstream: JSON.parse(text) })
    } catch {
      return NextResponse.json({ ok: true, upstream: text })
    }
  } catch (error) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: CSP_UPDATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: auditEnvironmentId,
      error,
      details: {
        upstreamApi: CSP_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(error, { fallback: 'Unexpected error updating CSP settings', status: 500, logPrefix: 'PP CSP settings' })
  }
}
