// GET /api/power-platform/dataverse/solutions/[solutionId]/components?instanceUrl=...
// Returns the solution's components grouped by component type, with friendly
// names hydrated for the common types (tables, apps, flows, agents, connection
// references, environment variables, security roles, views, forms and more).
//
// Types that cannot be hydrated stay as opaque rows so the UI still shows counts
// and object IDs. Every ID keeps a row, so a lookup that fails or finds nothing
// is visible instead of silently shrinking a category. Environment variables and
// connection references also report whether they are ready for a deployment.
import { NextResponse } from 'next/server'

import { toClientError } from '@/lib/api-errors'
import { cache10min } from '@/lib/cache'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { loadSolutionComponents } from '@/lib/power-platform/solution-components.server'
import { readSolutionCache, solutionComponentsCacheKey } from '@/lib/power-platform/solutionCache.server'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseSolutionDetailsQuerySchema } from '@/lib/schemas/dataverseSolutions'
import { BracedGuidSchema } from '@/lib/schemas/primitives'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type ComponentsRouteParams = Promise<{ solutionId?: string }> | { solutionId?: string }

export const GET = withRouteTemplate(async ({ request, session, params }) => {
  const resolved = await (params as ComponentsRouteParams)
  const solutionId = BracedGuidSchema.safeParse(resolved?.solutionId ?? '')
  if (!solutionId.success) {
    return NextResponse.json({ error: 'Invalid solutionId' }, { status: 400 })
  }

  const query = DataverseSolutionDetailsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!query.success) {
    return NextResponse.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
  }
  const { instanceUrl, refresh } = query.data

  try {
    const data = await readSolutionCache(
      solutionComponentsCacheKey(session, instanceUrl, solutionId.data),
      { refresh, cache: cache10min },
      async () =>
        loadSolutionComponents({
          instanceUrl,
          token: await getUserDataverseToken(instanceUrl),
          solutionId: solutionId.data,
        }),
    )
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to load solution components',
      logPrefix: 'solution components',
    })
  }
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to load solution components',
})
