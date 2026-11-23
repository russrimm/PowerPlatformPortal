import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { trackPortalActivity } from '@/lib/activity-telemetry'
import { GUID_RE } from '@/lib/validators'
import {
  NonEmptyStringSchema,
  proxyEnvironmentGroupsRequest,
} from '../../../environment-groups/_shared'

interface RouteContext {
  params: Promise<{ environmentId: string }>
}

export async function GET(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) {
    trackPortalActivity(request, {
      action: 'environment_operations_list',
      area: 'power_platform',
      outcome: 'unauthorized',
      statusCode: 401,
    })
    return UNAUTHORIZED_RESPONSE()
  }

  const { environmentId } = await context.params
  const parsedEnvironmentId = NonEmptyStringSchema.safeParse(environmentId)
  if (!parsedEnvironmentId.success || !GUID_RE.test(parsedEnvironmentId.data)) {
    trackPortalActivity(
      request,
      {
        action: 'environment_operations_list',
        area: 'power_platform',
        outcome: 'validation_error',
        statusCode: 400,
        details: 'invalid environmentId',
      },
      session
    )
    return NextResponse.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
  }

  const limit = request.nextUrl.searchParams.get('limit')?.trim()
  const continuationToken = request.nextUrl.searchParams.get('continuationToken')?.trim()

  const query = new URLSearchParams()
  if (limit) query.set('limit', limit)
  if (continuationToken) query.set('continuationToken', continuationToken)
  const queryString = query.toString()

  const path = `/environmentmanagement/environments/${encodeURIComponent(parsedEnvironmentId.data)}/operations${queryString ? `?${queryString}` : ''}`

  try {
    const response = await proxyEnvironmentGroupsRequest({
      method: 'GET',
      path,
    })

    trackPortalActivity(
      request,
      {
        action: 'environment_operations_list',
        area: 'power_platform',
        outcome: response.ok ? 'success' : 'failure',
        statusCode: response.status,
        resourceType: 'environment',
        resourceId: parsedEnvironmentId.data,
      },
      session
    )

    return response
  } catch (error) {
    console.error('[Environment Operations] List error:', error)
    trackPortalActivity(
      request,
      {
        action: 'environment_operations_list',
        area: 'power_platform',
        outcome: 'failure',
        statusCode: 500,
        resourceType: 'environment',
        resourceId: parsedEnvironmentId.data,
        details: 'Failed to list environment operations',
      },
      session
    )
    return toClientError(error, { fallback: "Failed to list environment operations", status: 500 })
  }
}
