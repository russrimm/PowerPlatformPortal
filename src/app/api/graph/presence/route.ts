import { NextResponse, type NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import { assertHomeTenantGraphScope } from '@/lib/tenants/graphScope'
import { getGraphClientForUser } from '@/lib/graphClient'
import { presenceIdsSchema } from '@/lib/presence'
import { readUserPresences } from '@/lib/presence.server'

/**
 * GET /api/graph/presence?ids=<comma-separated user object IDs>
 * Read-only bulk Teams presence (maximum 100 IDs). Legacy ?userId=<GUID>
 * retains the single-object response shape. Provider failures are not presence.
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const params = new URL(request.url).searchParams
    const single = params.get('userId')
    const bulk = params.get('ids')
    const input = presenceIdsSchema.safeParse(single ? [single] : bulk?.split(','))
    if (!input.success || (single !== null && bulk !== null) ||
        [...params.keys()].some(key => !['userId', 'ids', 'tenant'].includes(key)) ||
        ['userId', 'ids', 'tenant'].some(key => params.getAll(key).length > 1)) {
      return NextResponse.json({ error: 'Provide userId or 1-100 comma-separated user object IDs' }, { status: 400 })
    }
    await assertHomeTenantGraphScope()
    const context = await authorizeTenant('portal.read')
    if (context.tenantId.toLowerCase() !== session.user?.tenantId?.toLowerCase() ||
        (params.has('tenant') && params.get('tenant')?.toLowerCase() !== context.tenantId.toLowerCase())) {
      throw new TenantAccessError('Presence is unavailable for this tenant scope', 403)
    }
    const client = await getGraphClientForUser()
    const result = await readUserPresences(client, input.data)
    if (single && !result.value.length) {
      return NextResponse.json({ error: 'Presence not returned' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })
    }
    return NextResponse.json(single ? result.value[0] : result, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const response = toClientError(error, { fallback: 'Unable to read Teams presence', logPrefix: 'Teams Presence' })
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  }
}
