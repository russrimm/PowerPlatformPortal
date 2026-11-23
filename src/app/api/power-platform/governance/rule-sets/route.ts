import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { proxyGovernanceRequest } from './_shared'
import { cache10min } from '@/lib/cache'

const ODATA_PARAMS = new Set(['$select', '$filter', '$expand', '$skiptoken', '$top'])

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const incoming = request.nextUrl.searchParams
    const query = new URLSearchParams()

    for (const [key, value] of incoming.entries()) {
      if (!ODATA_PARAMS.has(key)) continue
      query.set(key, value)
    }

    return await proxyGovernanceRequest({
      method: 'GET',
      path: '/governance/ruleSets',
      query,
    })
  } catch (error) {
    console.error('[Rule Sets] List error:', error)
    return toClientError(error, { fallback: "Failed to list governance rule sets", status: 500 })
  }
}
