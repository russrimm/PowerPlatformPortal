import { NextResponse } from 'next/server'

import { toClientError } from '@/lib/api-errors'
import { cache2min } from '@/lib/cache'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { loadSolutionDetails } from '@/lib/power-platform/solution-details.server'
import { readSolutionCache, solutionDetailsCacheKey } from '@/lib/power-platform/solutionCache.server'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseSolutionDetailsQuerySchema } from '@/lib/schemas/dataverseSolutions'
import { BracedGuidSchema } from '@/lib/schemas/primitives'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type DetailsRouteParams = Promise<{ solutionId?: string }> | { solutionId?: string }

/**
 * GET /api/power-platform/dataverse/solutions/[solutionId]/details
 *
 * Returns every documented metadata field of one solution (publisher, creator,
 * patch lineage, source control, signature, upgrade state) plus supporting
 * sections: patches, the staged-upgrade holding solution, recent solution
 * history and, on request, missing dependencies.
 *
 * Query parameters:
 * - instanceUrl: canonical Dataverse URL (required)
 * - include=dependencies: also run RetrieveMissingDependencies (slow on large solutions)
 * - refresh=true: bypass the short-lived cache after a change
 *
 * Each supporting section carries its own status so a table the caller cannot
 * read never looks like an empty result.
 */
export const GET = withRouteTemplate(async ({ request, session, params }) => {
  const resolved = await (params as DetailsRouteParams)
  const solutionId = BracedGuidSchema.safeParse(resolved?.solutionId ?? '')
  if (!solutionId.success) {
    return NextResponse.json({ error: 'Invalid solutionId' }, { status: 400 })
  }

  const query = DataverseSolutionDetailsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!query.success) {
    return NextResponse.json({ error: 'Invalid solution details request', issues: query.error.issues }, { status: 400 })
  }
  const { instanceUrl, include, refresh } = query.data
  const includeDependencies = include === 'dependencies'

  try {
    const load = async () =>
      loadSolutionDetails({
        instanceUrl,
        token: await getUserDataverseToken(instanceUrl),
        solutionId: solutionId.data,
        includeDependencies,
      })

    const details = await readSolutionCache(
      solutionDetailsCacheKey(session, instanceUrl, solutionId.data, includeDependencies),
      { refresh, cache: cache2min },
      load,
    )
    return NextResponse.json(details, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to load solution details',
      logPrefix: 'solution details',
    })
  }
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to load solution details',
})
