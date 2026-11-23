import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'

import { cache10min } from '@/lib/cache'
import {
  IncludeRuleSetCountsQuerySchema,
  proxyRuleBasedPoliciesRequest,
} from '../_shared'

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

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
      path: '/governance/ruleBasedPolicies/assignments',
      query,
    })
  } catch (error) {
    console.error('[Rule Based Policies] List assignments error:', error)
    return toClientError(error, { fallback: "Failed to list rule based policy assignments", status: 500 })
  }
}
