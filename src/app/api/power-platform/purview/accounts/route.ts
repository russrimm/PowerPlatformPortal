import { NextResponse, type NextRequest } from 'next/server'

import { isRefreshRequest } from '@/lib/cache'
import { loadAccounts } from '@/lib/power-platform/purview/service.server'

import { NO_STORE, authorizePurviewRequest, purviewErrorResponse } from '../_shared'

/**
 * GET /api/power-platform/purview/accounts
 *
 * The tenant endpoint plus the classic Purview accounts the signed-in user can
 * read in Azure Resource Graph. Read-only; `?refresh=true` bypasses the
 * five-minute per-user cache.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  const guard = await authorizePurviewRequest()
  if ('response' in guard) return guard.response
  try {
    return NextResponse.json(await loadAccounts(guard.session, isRefreshRequest(request)), { headers: NO_STORE })
  } catch (error) {
    return purviewErrorResponse(error, 'Purview Accounts')
  }
}
