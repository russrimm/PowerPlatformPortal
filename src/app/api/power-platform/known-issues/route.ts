import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { fetchPowerPlatformKnownIssues } from './_data'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const data = await cache10min(scopeCacheKey('pp:known-issues', session), fetchPowerPlatformKnownIssues)
    return NextResponse.json(data)
  } catch (error) {
    return toClientError(error, { fallback: "Internal server error" })
  }
}
