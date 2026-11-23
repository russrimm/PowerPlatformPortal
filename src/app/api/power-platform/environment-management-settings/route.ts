// API route for Power Platform Environment Management Settings
// Docs: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-management-settings/list-environment-management-settings

import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { verifyAuth, UNAUTHORIZED_RESPONSE, createErrorResponse, requirePermission } from '@/lib/api-auth'
import { trackPortalActivity } from '@/lib/activity-telemetry'
import { validateCsrf } from '@/lib/csrf'
import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { cache10min } from '@/lib/cache'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { toClientError } from '@/lib/api-errors'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const runtime = 'nodejs'

const AUDIT_SERVICE = 'Power Platform'
const AUDIT_TARGET_TYPE = 'environmentManagementSettings'

const API_BASE = 'https://api.powerplatform.com'
const API_VERSION = '2024-10-01'
const SettingsBodySchema = z.record(z.string(), z.unknown())

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const RETRYABLE = new Set([429, 502, 503, 504])

async function fetchWithRetries(
  url: string,
  method: 'GET' | 'POST' | 'PATCH',
  headers: Record<string, string>,
  body?: unknown,
  maxAttempts = 3
): Promise<Response> {
  let lastRes!: Response
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    lastRes = await fetch(url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    if (lastRes.ok || !RETRYABLE.has(lastRes.status)) return lastRes
    let delay = 200 * attempt + Math.floor(Math.random() * 200)
    if (lastRes.status === 429) {
      const ra = lastRes.headers.get('retry-after')
      const raMs = ra && !isNaN(Number(ra)) ? Number(ra) * 1000 : 0
      if (raMs > 0) delay = Math.max(delay, raMs)
    }
    await sleep(delay)
  }
  return lastRes
}

function normalizeEnvironmentId(rawEnvironmentId: string): string {
  let environmentId = rawEnvironmentId

  if (environmentId.includes('/')) {
    const parts = environmentId.split('/').filter(Boolean)
    const idx = parts.lastIndexOf('environments')
    environmentId = idx >= 0 && parts[idx + 1] ? parts[idx + 1] : parts[parts.length - 1]
  }

  return environmentId
}

function buildSettingsUrl(environmentId: string, top?: string | null, select?: string | null): URL {
  const url = new URL(
    `${API_BASE}/environmentmanagement/environments/${encodeURIComponent(environmentId)}/settings`
  )
  url.searchParams.set('api-version', API_VERSION)
  if (top) url.searchParams.set('$top', top)
  if (select) url.searchParams.set('$select', select)
  return url
}

async function getCommonHeaders(): Promise<Record<string, string>> {
  const accessToken = await getPowerPlatformTokenForUser()
  const correlationId = randomUUID()

  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'x-ms-client-request-id': correlationId,
    'x-ms-correlation-id': correlationId,
  }
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) {
    trackPortalActivity(req, {
      action: 'environment_settings_list',
      area: 'power_platform',
      outcome: 'unauthorized',
      statusCode: 401,
    })
    return UNAUTHORIZED_RESPONSE()
  }

  try {
    const { searchParams } = new URL(req.url)
    const rawEnvironmentId = searchParams.get('environmentId') || searchParams.get('envId') || ''
    const top = searchParams.get('$top')
    const select = searchParams.get('$select')

    if (!rawEnvironmentId) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_list',
          area: 'power_platform',
          outcome: 'validation_error',
          statusCode: 400,
          details: 'Missing environmentId',
        },
        session
      )
      return NextResponse.json(
        { error: 'Missing environmentId', details: 'Provide ?environmentId=<environment-guid>' },
        { status: 400 }
      )
    }

    const environmentId = normalizeEnvironmentId(rawEnvironmentId)

    // Reject Default-* special IDs (not supported for this endpoint)
    if (/^Default-/i.test(environmentId)) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_list',
          area: 'power_platform',
          outcome: 'validation_error',
          statusCode: 400,
          resourceType: 'environment',
          resourceId: environmentId,
          details: 'Default environment is not supported',
        },
        session
      )
      return NextResponse.json(
        {
          error: 'Environment not supported',
          details:
            'The Default environment is not supported by the Environment Management Settings API. Select a Production/Developer environment with a GUID id.',
        },
        { status: 400 }
      )
    }

    const commonHeaders = await getCommonHeaders()
    const url = buildSettingsUrl(environmentId, top, select)
    const apiRes = await fetchWithRetries(url.toString(), 'GET', commonHeaders)

    if (!apiRes.ok) {
      const errText = await apiRes.text().catch(() => '')

      // If 404 or transient, try resolving environment and retrying with fallback ID
      if (apiRes.status === 404 || RETRYABLE.has(apiRes.status)) {
        try {
          const envUrl = new URL(
            `${API_BASE}/environmentmanagement/environments/${encodeURIComponent(environmentId)}`
          )
          envUrl.searchParams.set('api-version', API_VERSION)
          const envRes = await fetchWithRetries(envUrl.toString(), 'GET', commonHeaders, undefined, 2)

          if (envRes.ok) {
            const envData = (await envRes.json()) as Record<string, unknown>
            const fallbackId = (envData?.dataverseId || envData?.id) as string | undefined
            if (fallbackId && fallbackId !== environmentId) {
              const retryUrl = new URL(
                `${API_BASE}/environmentmanagement/environments/${encodeURIComponent(fallbackId)}/settings`
              )
              retryUrl.searchParams.set('api-version', API_VERSION)
              if (top) retryUrl.searchParams.set('$top', top)
              if (select) retryUrl.searchParams.set('$select', select)
              const retryRes = await fetchWithRetries(retryUrl.toString(), 'GET', commonHeaders)
              if (retryRes.ok) {
                return NextResponse.json(await retryRes.json())
              }
            }
          }
        } catch {
          // Fallback resolution failed — fall through to return primary error
        }
      }

      trackPortalActivity(
        req,
        {
          action: 'environment_settings_list',
          area: 'power_platform',
          outcome: 'failure',
          statusCode: apiRes.status,
          resourceType: 'environment',
          resourceId: environmentId,
          details: `Upstream error while listing settings: ${apiRes.status}`,
        },
        session
      )

      return createErrorResponse('Failed to fetch environment management settings', apiRes.status, errText)
    }

    trackPortalActivity(
      req,
      {
        action: 'environment_settings_list',
        area: 'power_platform',
        outcome: 'success',
        statusCode: 200,
        resourceType: 'environment',
        resourceId: environmentId,
      },
      session
    )

    return NextResponse.json(await apiRes.json())
  } catch (err) {
    console.error('[env-mgmt-settings] Error:', err)
    trackPortalActivity(
      req,
      {
        action: 'environment_settings_list',
        area: 'power_platform',
        outcome: 'failure',
        statusCode: 500,
        details: err instanceof Error ? err.message : 'Unknown server error',
      },
      session
    )
    return toClientError(err, {
      fallback: 'Unexpected error fetching environment management settings',
      status: 500,
      logPrefix: 'env-mgmt-settings',
    })
  }
}

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) {
    trackPortalActivity(req, {
      action: 'environment_settings_create',
      area: 'power_platform',
      outcome: 'unauthorized',
      statusCode: 401,
    })
    return UNAUTHORIZED_RESPONSE()
  }

  const denied = requirePermission(session, 'portal.write')
  if (denied) {
    trackPortalActivity(req, {
      action: 'environment_settings_create',
      area: 'power_platform',
      outcome: 'unauthorized',
      statusCode: 403,
    })
    return denied
  }

  const csrf = validateCsrf(req)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  // Hoisted so the catch block can still name the environment that was being
  // written to when an unexpected error interrupts the call.
  let auditedEnvironmentId: string | undefined

  try {
    const { searchParams } = new URL(req.url)
    const rawEnvironmentId = searchParams.get('environmentId') || searchParams.get('envId') || ''
    if (!rawEnvironmentId) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_create',
          area: 'power_platform',
          outcome: 'validation_error',
          statusCode: 400,
          details: 'Missing environmentId',
        },
        session
      )
      return NextResponse.json(
        { error: 'Missing environmentId', details: 'Provide ?environmentId=<environment-guid>' },
        { status: 400 }
      )
    }

    const environmentId = normalizeEnvironmentId(rawEnvironmentId)
    auditedEnvironmentId = environmentId
    if (/^Default-/i.test(environmentId)) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_create',
          area: 'power_platform',
          outcome: 'validation_error',
          statusCode: 400,
          resourceType: 'environment',
          resourceId: environmentId,
          details: 'Default environment is not supported',
        },
        session
      )
      return NextResponse.json(
        {
          error: 'Environment not supported',
          details:
            'The Default environment is not supported by the Environment Management Settings API. Select a Production/Developer environment with a GUID id.',
        },
        { status: 400 }
      )
    }

    const body = await req.json().catch(() => null)
    const parsed = SettingsBodySchema.safeParse(body)
    if (!parsed.success) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_create',
          area: 'power_platform',
          outcome: 'validation_error',
          statusCode: 400,
          resourceType: 'environment',
          resourceId: environmentId,
          details: 'Invalid request body',
        },
        session
      )
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const headers = await getCommonHeaders()
    const url = buildSettingsUrl(environmentId)
    const apiRes = await fetchWithRetries(url.toString(), 'POST', headers, parsed.data)
    const responseText = await apiRes.text().catch(() => '')

    if (!apiRes.ok) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_create',
          area: 'power_platform',
          outcome: 'failure',
          statusCode: apiRes.status,
          resourceType: 'environment',
          resourceId: environmentId,
          details: `Upstream error while creating settings: ${apiRes.status}`,
        },
        session
      )
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'power-platform.environment-settings.create',
        service: AUDIT_SERVICE,
        targetType: AUDIT_TARGET_TYPE,
        targetId: environmentId,
        error: { statusCode: apiRes.status, message: responseText.slice(0, 400) },
        details: { changedFields: Object.keys(parsed.data) },
      })
      return createErrorResponse(
        'Failed to create environment management settings',
        apiRes.status,
        responseText
      )
    }

    trackPortalActivity(
      req,
      {
        action: 'environment_settings_create',
        area: 'power_platform',
        outcome: 'success',
        statusCode: 200,
        resourceType: 'environment',
        resourceId: environmentId,
      },
      session
    )

    // Setting names are recorded, values are not, because a settings payload can
    // carry tenant configuration detail.
    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: 'power-platform.environment-settings.create',
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      targetId: environmentId,
      details: { changedFields: Object.keys(parsed.data) },
    })

    const contentType = apiRes.headers.get('content-type') || ''
    if (!responseText) return NextResponse.json({})
    if (contentType.includes('application/json')) {
      return NextResponse.json(JSON.parse(responseText))
    }
    return NextResponse.json({ raw: responseText })
  } catch (err) {
    console.error('[env-mgmt-settings] Create error:', err)
    trackPortalActivity(
      req,
      {
        action: 'environment_settings_create',
        area: 'power_platform',
        outcome: 'failure',
        statusCode: 500,
        details: err instanceof Error ? err.message : 'Unknown server error',
      },
      session
    )
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'power-platform.environment-settings.create',
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      targetId: auditedEnvironmentId,
      error: err,
    })
    return toClientError(err, {
      fallback: 'Unexpected error creating environment management settings',
      status: 500,
      logPrefix: 'env-mgmt-settings',
    })
  }
}

export async function PATCH(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) {
    trackPortalActivity(req, {
      action: 'environment_settings_update',
      area: 'power_platform',
      outcome: 'unauthorized',
      statusCode: 401,
    })
    return UNAUTHORIZED_RESPONSE()
  }

  const denied = requirePermission(session, 'portal.write')
  if (denied) {
    trackPortalActivity(req, {
      action: 'environment_settings_update',
      area: 'power_platform',
      outcome: 'unauthorized',
      statusCode: 403,
    })
    return denied
  }

  const csrf = validateCsrf(req)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  let auditedEnvironmentId: string | undefined

  try {
    const { searchParams } = new URL(req.url)
    const rawEnvironmentId = searchParams.get('environmentId') || searchParams.get('envId') || ''
    if (!rawEnvironmentId) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_update',
          area: 'power_platform',
          outcome: 'validation_error',
          statusCode: 400,
          details: 'Missing environmentId',
        },
        session
      )
      return NextResponse.json(
        { error: 'Missing environmentId', details: 'Provide ?environmentId=<environment-guid>' },
        { status: 400 }
      )
    }

    const environmentId = normalizeEnvironmentId(rawEnvironmentId)
    auditedEnvironmentId = environmentId
    if (/^Default-/i.test(environmentId)) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_update',
          area: 'power_platform',
          outcome: 'validation_error',
          statusCode: 400,
          resourceType: 'environment',
          resourceId: environmentId,
          details: 'Default environment is not supported',
        },
        session
      )
      return NextResponse.json(
        {
          error: 'Environment not supported',
          details:
            'The Default environment is not supported by the Environment Management Settings API. Select a Production/Developer environment with a GUID id.',
        },
        { status: 400 }
      )
    }

    const body = await req.json().catch(() => null)
    const parsed = SettingsBodySchema.safeParse(body)
    if (!parsed.success) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_update',
          area: 'power_platform',
          outcome: 'validation_error',
          statusCode: 400,
          resourceType: 'environment',
          resourceId: environmentId,
          details: 'Invalid request body',
        },
        session
      )
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const headers = await getCommonHeaders()
    const url = buildSettingsUrl(environmentId)
    const apiRes = await fetchWithRetries(url.toString(), 'PATCH', headers, parsed.data)
    const responseText = await apiRes.text().catch(() => '')

    if (!apiRes.ok) {
      trackPortalActivity(
        req,
        {
          action: 'environment_settings_update',
          area: 'power_platform',
          outcome: 'failure',
          statusCode: apiRes.status,
          resourceType: 'environment',
          resourceId: environmentId,
          details: `Upstream error while updating settings: ${apiRes.status}`,
        },
        session
      )
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'power-platform.environment-settings.update',
        service: AUDIT_SERVICE,
        targetType: AUDIT_TARGET_TYPE,
        targetId: environmentId,
        error: { statusCode: apiRes.status, message: responseText.slice(0, 400) },
        details: { changedFields: Object.keys(parsed.data) },
      })
      return createErrorResponse(
        'Failed to update environment management settings',
        apiRes.status,
        responseText
      )
    }

    trackPortalActivity(
      req,
      {
        action: 'environment_settings_update',
        area: 'power_platform',
        outcome: 'success',
        statusCode: 200,
        resourceType: 'environment',
        resourceId: environmentId,
      },
      session
    )

    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: 'power-platform.environment-settings.update',
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      targetId: environmentId,
      details: { changedFields: Object.keys(parsed.data) },
    })

    const contentType = apiRes.headers.get('content-type') || ''
    if (!responseText) return NextResponse.json({})
    if (contentType.includes('application/json')) {
      return NextResponse.json(JSON.parse(responseText))
    }
    return NextResponse.json({ raw: responseText })
  } catch (err) {
    console.error('[env-mgmt-settings] Update error:', err)
    trackPortalActivity(
      req,
      {
        action: 'environment_settings_update',
        area: 'power_platform',
        outcome: 'failure',
        statusCode: 500,
        details: err instanceof Error ? err.message : 'Unknown server error',
      },
      session
    )
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'power-platform.environment-settings.update',
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      targetId: auditedEnvironmentId,
      error: err,
    })
    return toClientError(err, {
      fallback: 'Unexpected error updating environment management settings',
      status: 500,
      logPrefix: 'env-mgmt-settings',
    })
  }
}
