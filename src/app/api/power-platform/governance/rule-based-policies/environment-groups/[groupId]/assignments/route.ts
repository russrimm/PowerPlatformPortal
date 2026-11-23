import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'

import { cache10min } from '@/lib/cache'
import {
  IncludeRuleSetCountsQuerySchema,
  NonEmptyStringSchema,
  proxyRuleBasedPoliciesRequest,
} from '../../../_shared'

interface RouteContext {
  params: Promise<{ groupId: string }>
}

export async function GET(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { groupId } = await context.params
  const idParsed = NonEmptyStringSchema.safeParse(groupId)
  if (!idParsed.success) {
    return NextResponse.json({ error: 'groupId is required' }, { status: 400 })
  }

  const parsed = IncludeRuleSetCountsQuerySchema.safeParse({
    includeRuleSetCounts:
      new URL(request.url).searchParams.get('includeRuleSetCounts') ?? 'true',
  })

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'Invalid query parameter',
        details: parsed.error.flatten(),
      },
      { status: 400 }
    )
  }

  try {
    const query = new URLSearchParams({
      includeRuleSetCounts: String(parsed.data.includeRuleSetCounts),
    })

    return await proxyRuleBasedPoliciesRequest({
      method: 'GET',
      path: `/governance/ruleBasedPolicies/environmentGroups/${encodeURIComponent(idParsed.data)}/assignments`,
      query,
    })
  } catch (error) {
    console.error('[Rule Based Policies] List assignments by environment group error:', error)
    return toClientError(error, { fallback: "Failed to list assignments by environment group", status: 500 })
  }
}
