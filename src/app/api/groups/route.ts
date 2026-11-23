import { NextResponse } from 'next/server'
import { getDelegatedGraphClient, DelegatedAuthError } from '@/lib/delegatedGraph'
import { getAllPagesWithCompleteness } from '@/lib/graphClient'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { assertHomeTenantGraphScope } from '@/lib/tenants/graphScope'

/**
 * GET /api/groups
 * Retrieves all groups in the directory, following @odata.nextLink for pagination.
 */
export async function GET(request: Request) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    await assertHomeTenantGraphScope()
    const { searchParams } = new URL(request.url)
    const noCache = searchParams.get('nocache') === '1'
    const search = searchParams.get('search')?.trim() ?? ''

    // Fast server-side search via Graph $search — used by the security group picker
    if (search) {
      const client = await getDelegatedGraphClient()
      const response = await client
        .api('/groups')
        .header('ConsistencyLevel', 'eventual')
        .query({ $search: `"displayName:${search}"`, $count: 'true' })
        .select('id,displayName,description,mail,securityEnabled,mailEnabled')
        .filter('securityEnabled eq true')
        .top(20)
        .get()
      const groups = (response.value || []).map((g: any) => ({
        id: g.id,
        displayName: g.displayName,
        description: g.description || null,
        mail: g.mail || null,
        securityEnabled: g.securityEnabled,
        mailEnabled: g.mailEnabled,
      }))
      return NextResponse.json({ groups })
    }

    const fetchGroups = async () => {
      const client = await getDelegatedGraphClient()

      // Previously an unbounded `while (true)` nextLink walk: correct for a
      // small tenant, but a directory with hundreds of thousands of groups
      // turned this route into a timeout and a throttling burst. Cap the walk
      // and report `complete: false` instead, so a very large tenant degrades
      // to a labelled partial list rather than an outage.
      const { items, complete } = await getAllPagesWithCompleteness<Record<string, any>>(
        '/groups',
        client,
        {
          select: 'id,displayName,description,mail,groupTypes,securityEnabled,mailEnabled',
          pageSize: 999,
          maxPages: 20,
          label: 'groups',
        }
      )

      const allGroups = items.map((group: any) => ({
        id: group.id,
        displayName: group.displayName,
        description: group.description || null,
        mail: group.mail || null,
        groupTypes: group.groupTypes || [],
        securityEnabled: group.securityEnabled,
        mailEnabled: group.mailEnabled,
      }))

      // Sort by display name
      allGroups.sort((a: any, b: any) => (a.displayName ?? '').localeCompare(b.displayName ?? ''))

      return { groups: allGroups, complete, ...(complete ? {} : { truncated: true }) }
    }

    const data = noCache
      ? await fetchGroups()
      : await cache5min(scopeCacheKey('groups', session), fetchGroups, ['groups', 'graph-api'])

    return NextResponse.json(data, {
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Cache': noCache ? 'BYPASS' : 'HIT'
      }
    })
  } catch (error: any) {
    console.error('Error fetching groups:', error)
    return toClientError(error, { fallback: "Failed to fetch groups" })
  }
}
