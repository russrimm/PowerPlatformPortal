import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { isRefreshRequest } from '@/lib/cache'
import { loadSection } from '@/lib/power-platform/purview/service.server'
import { SECTION_IDS } from '@/lib/power-platform/purview/types'

import { NO_STORE, authorizePurviewRequest, invalidRequest, purviewErrorResponse, resolveAccount } from '../_shared'

/**
 * GET /api/power-platform/purview/section?account=tenant|<name>.purview.azure.com&section=<id>
 *
 * One Purview API surface for the signed-in user. A refused or missing API comes
 * back as a section status (HTTP 200); only a missing delegated grant is an
 * error (401, consentRequired). Read-only; `?refresh=true` bypasses the cache.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

const QuerySchema = z.object({
  account: z.string().max(120).default('tenant'),
  section: z.enum(SECTION_IDS),
})

export async function GET(request: NextRequest) {
  const guard = await authorizePurviewRequest()
  if ('response' in guard) return guard.response

  const params = new URL(request.url).searchParams
  const parsed = QuerySchema.safeParse({
    account: params.get('account') ?? undefined,
    section: params.get('section') ?? undefined,
  })
  if (!parsed.success) return invalidRequest(parsed.error.issues)
  const account = resolveAccount(parsed.data.account)
  if ('response' in account) return account.response

  try {
    const payload = await loadSection(guard.session, account.target, parsed.data.section, isRefreshRequest(request))
    return NextResponse.json(payload, { headers: NO_STORE })
  } catch (error) {
    return purviewErrorResponse(error, 'Purview Section')
  }
}
