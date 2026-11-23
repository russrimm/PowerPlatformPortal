import { NextResponse, NextRequest } from 'next/server'
import { z } from 'zod'

import { getServerTokens } from '@/lib/getServerToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

function sanitizeEntitySetName(val: string | undefined | null): string | null {
  if (!val) return null
  if (!/^[A-Za-z0-9_]+$/.test(val)) return null
  return val
}

function basicSameOriginCheck(request: NextRequest) {
  const origin = request.headers.get('origin')
  if (!origin) return null

  try {
    const requestOrigin = new URL(request.url).origin
    if (origin !== requestOrigin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  } catch {
    // If URL parsing fails, do not block by default.
  }

  return null
}

const CreateRowSchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  logicalName: z.string().min(1).optional(),
  entitySetName: z.string().min(1).optional(),
  data: z.record(z.string(), z.unknown()),
})

/**
 * POST /api/power-platform/table-data/create
 * Create a Dataverse table record
 * Body: {
 *   instanceUrl: string,
 *   logicalName?: string,
 *   entitySetName?: string,
 *   data: object
 * }
 */
export async function POST(request: NextRequest) {
  // ALWAYS FIRST: Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const originCheck = basicSameOriginCheck(request)
  if (originCheck) return originCheck

  try {
    const rawBody = await request.json()
    const parsed = CreateRowSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const { instanceUrl, logicalName, entitySetName, data } = parsed.data
    const cleanedInstanceUrl = instanceUrl.replace(/\/$/, '')

    const sanitizedEntitySet = sanitizeEntitySetName(entitySetName)
    const sanitizedLogicalName = sanitizeEntitySetName(logicalName)
    const targetEntitySet = sanitizedEntitySet || (sanitizedLogicalName ? `${sanitizedLogicalName}s` : null)

    if (!targetEntitySet) {
      return NextResponse.json(
        { error: 'Missing entitySetName (or valid logicalName) for record creation' },
        { status: 400 }
      )
    }

    const { accessToken } = await getServerTokens()
    if (!accessToken) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    const auditBase = {
      request,
      session,
      operation: 'dataverse.table_data.create',
      service: 'power-platform' as const,
      targetType: 'dataverse_record',
    }
    // Record which columns were written, never the row values themselves.
    const auditDetails = {
      instanceHost: new URL(cleanedInstanceUrl).hostname,
      entitySetName: targetEntitySet,
      payloadFields: Object.keys(data ?? {}).sort(),
    }

    const createUrl = `${cleanedInstanceUrl}/api/data/v9.2/${targetEntitySet}`

    const response = await fetch(createUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Prefer: 'return=representation',
      },
      body: JSON.stringify(data),
    })

    const location = response.headers.get('OData-EntityId') || response.headers.get('Location') || null

    if (response.ok) {
      let created = null
      try {
        // With Prefer: return=representation this is typically JSON.
        created = await response.json()
      } catch {
        // Ignore if response has no body.
      }

      await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
      return NextResponse.json({ success: true, entitySetName: targetEntitySet, location, data: created })
    }

    let errorData
    try {
      errorData = await response.json()
    } catch {
      errorData = { error: `HTTP ${response.status}: ${response.statusText}` }
    }

    await logSensitiveActionFailure({
      ...auditBase,
      error: new Error(`Upstream returned ${response.status}`),
      details: { ...auditDetails, upstreamStatus: response.status },
    })

    return NextResponse.json(
      {
        error: errorData?.error?.message || errorData?.message || 'Create failed',
        details: errorData,
      },
      { status: response.status }
    )
  } catch (error) {
    console.error('[Table Data Create] Exception:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'dataverse.table_data.create',
      service: 'power-platform',
      targetType: 'dataverse_record',
      error,
    })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
