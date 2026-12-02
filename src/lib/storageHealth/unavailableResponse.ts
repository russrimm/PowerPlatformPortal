import { NextResponse } from 'next/server'
import type { Session } from 'next-auth'

import { getRoleFromSession, hasPermission } from '@/lib/rbac'

import { storeUnavailableBody, type StoreUnavailableError } from './unavailable'

/**
 * HTTP 503 for an unreadable portal store.
 *
 * The reason code is the same closed vocabulary the admin-only storage health
 * panel shows, so it is included only for callers who may open that panel
 * (`rbac.manage`). Everyone else learns that storage is unavailable and nothing
 * about why. Only the store name and reason are logged, never upstream text.
 */
export function storeUnavailableResponse(error: StoreUnavailableError, session: Session | null): NextResponse {
  const includeReason = hasPermission(getRoleFromSession(session), 'rbac.manage')
  console.error(`[storage] ${error.store} is unavailable (${error.reason}).`)
  return NextResponse.json(storeUnavailableBody(error, includeReason), {
    status: 503,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
