import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { ReleaseQuerySchema } from '@/lib/power-platform/readiness/release-contracts'
import { getPipelineEvidence } from '@/lib/power-platform/readiness/release-pipelines.server'
import { releaseErrorResponse } from '@/lib/power-platform/readiness/release-http.server'

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const parsed = ReleaseQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
  if (!parsed.success || [...request.nextUrl.searchParams.keys()].some(key => request.nextUrl.searchParams.getAll(key).length > 1)) {
    return NextResponse.json({ error: 'Invalid pipeline evidence request.' }, {
      status: 400, headers: { 'Cache-Control': 'no-store' },
    })
  }
  try {
    const evidence = await getPipelineEvidence(parsed.data, request.signal)
    return NextResponse.json(evidence, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return releaseErrorResponse(error, 'Pipeline evidence could not be loaded.')
  }
}
