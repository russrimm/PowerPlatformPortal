import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { validateCsrf } from '@/lib/csrf'
import { GUID_RE, LOGICAL_NAME_RE } from '@/lib/validators'

import { proxyAppManagementRequest } from '../../../../../_shared'

interface RouteContext {
  params: Promise<{ environmentId: string; uniqueName: string }>
}

const InstallRequestSchema = z.record(z.string(), z.unknown())

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed' }, { status: 403 })
  }

  const { environmentId, uniqueName } = await context.params
  const normalizedEnvironmentId = environmentId?.trim()
  const normalizedUniqueName = uniqueName?.trim()

  if (!normalizedEnvironmentId || !GUID_RE.test(normalizedEnvironmentId)) {
    return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
  }
  if (!normalizedUniqueName || !LOGICAL_NAME_RE.test(normalizedUniqueName)) {
    return NextResponse.json({ error: 'Invalid uniqueName' }, { status: 400 })
  }

  const auditBase = {
    request,
    session,
    operation: 'power_platform.application_package.install',
    service: 'power-platform' as const,
    targetType: 'application-package',
    targetId: normalizedUniqueName,
  }

  try {
    const body = await request.json().catch(() => null)
    const parsed = InstallRequestSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Invalid request body',
          details: parsed.error.flatten(),
        },
        { status: 400 }
      )
    }

    // proxyAppManagementRequest RETURNS an error response on a non-2xx upstream
    // instead of throwing, so the try/catch alone would record a false success.
    const upstream = await proxyAppManagementRequest({
      method: 'POST',
      path: `/appmanagement/environments/${encodeURIComponent(normalizedEnvironmentId)}/applicationPackages/${encodeURIComponent(normalizedUniqueName)}/install`,
      body: parsed.data,
    })

    const details = { environmentId: normalizedEnvironmentId, uniqueName: normalizedUniqueName }
    if (upstream.ok) {
      await logSensitiveActionSuccess({ ...auditBase, details })
    } else {
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${upstream.status}`),
        details: { ...details, upstreamStatus: upstream.status },
      })
    }
    return upstream
  } catch (error) {
    console.error('[App Management] Install application package error:', error)
    await logSensitiveActionFailure({
      ...auditBase,
      error,
      details: { environmentId: normalizedEnvironmentId, uniqueName: normalizedUniqueName },
    })
    return toClientError(error, { fallback: "Failed to install application package", status: 500 })
  }
}