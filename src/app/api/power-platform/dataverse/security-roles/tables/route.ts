import { NextRequest, NextResponse } from 'next/server'

import { UNAUTHORIZED_RESPONSE, reauthRequiredResponse, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { DataverseApiError, listTablePrivilegeMetadata } from '@/lib/dataverse/securityRoles'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { DATAVERSE_URL_ERROR, isValidDataverseUrl, normalizeDataverseUrl } from '@/lib/validators'

/**
 * GET /api/power-platform/dataverse/security-roles/tables?instanceUrl=...
 *
 * Returns every table in the environment together with its privilege metadata
 * (privilege ID, name, type, and which access levels the privilege supports).
 * This drives the permission matrix and maps a role privilege back to its table.
 */
export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const instanceUrl = req.nextUrl.searchParams.get('instanceUrl')
    if (!instanceUrl || !isValidDataverseUrl(instanceUrl)) {
      return NextResponse.json({ error: DATAVERSE_URL_ERROR }, { status: 400 })
    }

    const normalized = normalizeDataverseUrl(instanceUrl) as string

    // The delegated token must be acquired outside the cache callback because it
    // reads the session cookie, which is unavailable inside a cached function.
    const token = await getUserDataverseToken(normalized)

    const tables = await cache10min(scopeCacheKey(`pp:security-role-tables:${normalized}`, session), () =>
      listTablePrivilegeMetadata(normalized, token),
    )

    return NextResponse.json({ value: tables, count: tables.length })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) return reauthRequiredResponse(e.reason, e.requiredScopes)
    if (e instanceof DataverseApiError) {
      return toClientError(e, { fallback: 'Failed to load table privilege metadata', status: e.status })
    }
    return toClientError(e, { fallback: 'Failed to load table privilege metadata', status: 500 })
  }
}
