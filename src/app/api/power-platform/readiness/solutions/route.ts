import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { SolutionListQuerySchema } from '@/lib/power-platform/readiness/contracts'
import { listReadinessSolutions } from '@/lib/power-platform/readiness/dataverse.server'
import { readinessErrorResponse } from '@/lib/power-platform/readiness/transport.server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const session = await verifyAuth()
  if (!session) {
    const response = UNAUTHORIZED_RESPONSE()
    response.headers.set('Cache-Control', 'no-store')
    return response
  }
  try {
    const params = new URL(request.url).searchParams
    const parsed = SolutionListQuerySchema.safeParse(Object.fromEntries(params))
    if (!parsed.success || [...params.keys()].some(key => params.getAll(key).length !== 1)) {
      return Response.json({ error: 'Invalid readiness query' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
    }
    const result = await listReadinessSolutions(parsed.data.environmentId, parsed.data.tenant, request.signal)
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return readinessErrorResponse(error)
  }
}
