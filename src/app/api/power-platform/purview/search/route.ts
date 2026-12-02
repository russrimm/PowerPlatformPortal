import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { requireCsrf } from '@/lib/api-auth'
import { searchAssets } from '@/lib/power-platform/purview/service.server'
import { SEARCH_LIMITS } from '@/lib/power-platform/purview/types'
import { isFilterValue, isPlainQuery } from '@/lib/power-platform/purview/validation'

import { NO_STORE, authorizePurviewRequest, invalidRequest, purviewErrorResponse, resolveAccount } from '../_shared'

/**
 * POST /api/power-platform/purview/search
 *
 * Data Map asset search. Purview's search is a documented read-only POST, so
 * this route needs CSRF like the other read-only POST routes. The body holds
 * only validated keywords and a fixed set of filters; Purview's query body is
 * assembled on the server, so the browser cannot send arbitrary fields.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const filter = z.string().trim().refine(isFilterValue, 'Invalid filter value').optional()

const BodySchema = z
  .object({
    account: z.string().max(120).default('tenant'),
    keywords: z.string().refine((value) => isPlainQuery(value, 200), 'Keywords must be plain text up to 200 characters').default(''),
    filters: z
      .object({ entityType: filter, assetType: filter, classification: filter, label: filter, term: filter, collectionId: filter })
      .strict()
      .default({}),
    limit: z.number().int().min(1).max(SEARCH_LIMITS.maxLimit).default(SEARCH_LIMITS.defaultLimit),
    offset: z.number().int().min(0).max(SEARCH_LIMITS.maxOffset).default(0),
  })
  .strict()

export async function POST(request: NextRequest) {
  const guard = await authorizePurviewRequest({ beforeAuthorization: () => requireCsrf(request) })
  if ('response' in guard) return guard.response

  let body: z.infer<typeof BodySchema>
  try {
    const parsed = BodySchema.safeParse(await request.json())
    if (!parsed.success) return invalidRequest(parsed.error.issues)
    body = parsed.data
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE })
  }
  const account = resolveAccount(body.account)
  if ('response' in account) return account.response

  try {
    const payload = await searchAssets(account.target, {
      keywords: body.keywords,
      filters: body.filters,
      limit: body.limit,
      offset: body.offset,
    })
    return NextResponse.json(payload, { headers: NO_STORE })
  } catch (error) {
    return purviewErrorResponse(error, 'Purview Search')
  }
}
