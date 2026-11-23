import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { GUID_RE } from '@/lib/validators'

import { proxyAppManagementRequest } from '../../../../_shared'

interface RouteContext {
  params: Promise<{ environmentId: string; operationId: string }>
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { environmentId, operationId } = await context.params
  const normalizedEnvironmentId = environmentId?.trim()
  const normalizedOperationId = operationId?.trim()

  if (!normalizedEnvironmentId || !GUID_RE.test(normalizedEnvironmentId)) {
    return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
  }
  if (!normalizedOperationId || !GUID_RE.test(normalizedOperationId)) {
    return NextResponse.json({ error: 'Invalid operationId (must be a GUID)' }, { status: 400 })
  }

  try {
    return await proxyAppManagementRequest({
      method: 'GET',
      path: `/appmanagement/environments/${encodeURIComponent(normalizedEnvironmentId)}/operations/${encodeURIComponent(normalizedOperationId)}`,
    })
  } catch (error) {
    console.error('[App Management] Get application operation status error:', error)
    return toClientError(error, { fallback: "Failed to get application operation status", status: 500 })
  }
}