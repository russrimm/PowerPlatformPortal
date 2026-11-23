import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { GUID_RE } from '@/lib/validators'

import {
  NonEmptyStringSchema,
  proxyEnvironmentGroupsRequest,
} from '../../../../environment-groups/_shared'

interface RouteContext {
  params: Promise<{ environmentId: string; operationId: string }>
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { environmentId, operationId } = await context.params
  const parsedEnvironmentId = NonEmptyStringSchema.safeParse(environmentId)
  const parsedOperationId = NonEmptyStringSchema.safeParse(operationId)

  if (!parsedEnvironmentId.success || !GUID_RE.test(parsedEnvironmentId.data)) {
    return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
  }
  if (!parsedOperationId.success || !GUID_RE.test(parsedOperationId.data)) {
    return NextResponse.json({ error: 'Invalid operationId (must be a GUID)' }, { status: 400 })
  }

  try {
    return await proxyEnvironmentGroupsRequest({
      method: 'GET',
      path: `/environmentmanagement/environments/${encodeURIComponent(parsedEnvironmentId.data)}/operations/${encodeURIComponent(parsedOperationId.data)}`,
    })
  } catch (error) {
    console.error('[Environment Operations] Get operation detail error:', error)
    return toClientError(error, { fallback: "Failed to get environment operation details", status: 500 })
  }
}