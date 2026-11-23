import { NextResponse } from 'next/server'

import { toClientError } from '@/lib/api-errors'
import { cache10min } from '@/lib/cache'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { buildDataverseUrl, dataverseGetAllPages } from '@/lib/power-platform/dataverseRead.server'
import { normalizeSolutionHistoryRow, SOLUTION_HISTORY_COLUMNS } from '@/lib/power-platform/solution-metadata'
import { readSolutionCache, solutionHistoryCacheKey } from '@/lib/power-platform/solutionCache.server'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseSolutionHistoryQuerySchema } from '@/lib/schemas/dataverseSolutions'

const PAGE_SIZE = 100
const MAX_PAGES = 2

/**
 * GET /api/power-platform/dataverse/solution-history
 *
 * Reads the `msdyn_solutionhistory` rows for one solution, newest first, with
 * operation, sub-operation, status and outcome already labeled. `msdyn_result` is a
 * Boolean (true = Success), so the outcome is normalized here instead of in the browser.
 *
 * Query params:
 * - instanceUrl: canonical Dataverse URL (required)
 * - solutionId: solution GUID (required)
 * - refresh=true: bypass the cache after a change
 *
 * Returns `{ entries, truncated }`. `truncated` is true when older history exists
 * beyond the rows returned.
 */
export const GET = withRouteTemplate(async ({ request, session }) => {
  const parsed = DataverseSolutionHistoryQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid solution history request', issues: parsed.error.issues }, { status: 400 })
  }
  const { instanceUrl, solutionId, refresh } = parsed.data

  try {
    const data = await readSolutionCache(
      solutionHistoryCacheKey(session, instanceUrl, solutionId),
      { refresh, cache: cache10min },
      async () => {
        const token = await getUserDataverseToken(instanceUrl)
        const { rows, truncated } = await dataverseGetAllPages(
          buildDataverseUrl(instanceUrl, 'msdyn_solutionhistories', {
            $select: SOLUTION_HISTORY_COLUMNS.join(','),
            $filter: `msdyn_solutionid eq '${solutionId}'`,
            $orderby: 'msdyn_starttime desc',
          }),
          token,
          { maxPageSize: PAGE_SIZE, maxPages: MAX_PAGES },
        )
        return { entries: rows.map(normalizeSolutionHistoryRow), truncated }
      },
    )
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to load solution history',
      logPrefix: 'solution history',
    })
  }
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to load solution history',
})
