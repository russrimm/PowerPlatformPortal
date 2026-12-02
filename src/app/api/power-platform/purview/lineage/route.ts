import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { loadLineage } from '@/lib/power-platform/purview/service.server'
import { LINEAGE_DIRECTIONS, LINEAGE_LIMITS } from '@/lib/power-platform/purview/types'
import { isGuid } from '@/lib/power-platform/purview/validation'

import { NO_STORE, authorizePurviewRequest, invalidRequest, purviewErrorResponse, resolveAccount } from '../_shared'

/**
 * GET /api/power-platform/purview/lineage?account=...&guid=<asset id>&direction=BOTH&depth=3
 *
 * Lineage for one asset the user picked from a search result. The asset ID must
 * be a GUID, so it cannot change the request path.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const QuerySchema = z.object({
  account: z.string().max(120).default('tenant'),
  guid: z.string().refine(isGuid, 'guid must be an asset GUID'),
  direction: z.enum(LINEAGE_DIRECTIONS).default('BOTH'),
  depth: z.coerce.number().int().min(1).max(LINEAGE_LIMITS.maxDepth).default(LINEAGE_LIMITS.defaultDepth),
})

export async function GET(request: NextRequest) {
  const guard = await authorizePurviewRequest()
  if ('response' in guard) return guard.response

  const params = new URL(request.url).searchParams
  const parsed = QuerySchema.safeParse({
    account: params.get('account') ?? undefined,
    guid: params.get('guid') ?? undefined,
    direction: params.get('direction') ?? undefined,
    depth: params.get('depth') ?? undefined,
  })
  if (!parsed.success) return invalidRequest(parsed.error.issues)
  const account = resolveAccount(parsed.data.account)
  if ('response' in account) return account.response

  try {
    const payload = await loadLineage(account.target, parsed.data.guid, parsed.data.direction, parsed.data.depth)
    return NextResponse.json(payload, { headers: NO_STORE })
  } catch (error) {
    return purviewErrorResponse(error, 'Purview Lineage')
  }
}
