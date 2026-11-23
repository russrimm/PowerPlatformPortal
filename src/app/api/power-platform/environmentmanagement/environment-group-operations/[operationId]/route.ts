import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { GUID_RE } from '@/lib/validators'

import {
  NonEmptyStringSchema,
  proxyEnvironmentGroupsRequest,
} from '../../environment-groups/_shared'

interface RouteContext {
  params: Promise<{ operationId: string }>
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { operationId } = await context.params
  const parsedOperationId = NonEmptyStringSchema.safeParse(operationId)
  if (!parsedOperationId.success || !GUID_RE.test(parsedOperationId.data)) {
    return NextResponse.json({ error: 'Invalid operationId (must be a GUID)' }, { status: 400 })
  }

  try {
    return await proxyEnvironmentGroupsRequest({
      method: 'GET',
      path: `/environmentmanagement/environmentGroupOperations/${encodeURIComponent(parsedOperationId.data)}`,
    })
  } catch (error) {
    console.error('[Environment Groups] Get operation status error:', error)
    return toClientError(error, { fallback: "Failed to get environment group operation status", status: 500 })
  }
}
