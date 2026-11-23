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

function sanitizeRecordId(val: string | undefined | null): string | null {
  if (!val || typeof val !== 'string') return null
  const cleaned = val.replace(/[{}]/g, '').trim()
  if (!cleaned) return null
  // Accept GUIDs (most Dataverse PKs) and conservative alphanumeric IDs.
  if (/^[0-9a-fA-F-]{16,64}$/.test(cleaned)) return cleaned
  if (/^[A-Za-z0-9_-]{1,128}$/.test(cleaned)) return cleaned
  return null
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

const DeleteRowSchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  logicalName: z.string().min(1).optional(),
  entitySetName: z.string().min(1).optional(),
  recordId: z.string().min(1),
})

/**
 * POST /api/power-platform/table-data/delete
 * Delete a Dataverse table record.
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
    const parsed = DeleteRowSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const { instanceUrl, logicalName, entitySetName, recordId } = parsed.data
    const cleanedInstanceUrl = instanceUrl.replace(/\/$/, '')

    const sanitizedEntitySet = sanitizeEntitySetName(entitySetName)
    const sanitizedLogicalName = sanitizeEntitySetName(logicalName)
    const targetEntitySet = sanitizedEntitySet || (sanitizedLogicalName ? `${sanitizedLogicalName}s` : null)
    const sanitizedRecordId = sanitizeRecordId(recordId)

    if (!targetEntitySet || !sanitizedRecordId) {
      return NextResponse.json(
        { error: 'Missing/invalid entitySetName (or logicalName) or recordId' },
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
      operation: 'dataverse.table_data.delete',
      service: 'power-platform' as const,
      targetType: 'dataverse_record',
      targetId: sanitizedRecordId,
    }
    const auditDetails = {
      instanceHost: new URL(cleanedInstanceUrl).hostname,
      entitySetName: targetEntitySet,
    }

    const deleteUrl = `${cleanedInstanceUrl}/api/data/v9.2/${targetEntitySet}(${sanitizedRecordId})`

    const response = await fetch(deleteUrl, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (response.status === 204 || response.status === 200) {
      await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
      return NextResponse.json({ success: true, deleted: true, recordId: sanitizedRecordId })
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
        error: errorData?.error?.message || errorData?.message || 'Delete failed',
        details: errorData,
      },
      { status: response.status }
    )
  } catch (error) {
    console.error('[Table Data Delete] Exception:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'dataverse.table_data.delete',
      service: 'power-platform',
      targetType: 'dataverse_record',
      error,
    })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
