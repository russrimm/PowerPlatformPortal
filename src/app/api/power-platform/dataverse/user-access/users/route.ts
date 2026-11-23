import { NextRequest, NextResponse } from 'next/server'

import { UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { searchDataverseUsers } from '@/lib/dataverse/userAccess'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { UserSearchQuerySchema } from '@/lib/schemas/dataverseUserAccess'
import { normalizeDataverseUrl } from '@/lib/validators'

/**
 * GET /api/power-platform/dataverse/user-access/users?instanceUrl=...&q=...
 *
 * Finds Dataverse users by name, email, or user name for the User Access page.
 */
export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const parsed = UserSearchQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams))
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      )
    }

    const instanceUrl = normalizeDataverseUrl(parsed.data.instanceUrl) as string
    const token = await getUserDataverseToken(instanceUrl)
    const { items, truncated } = await searchDataverseUsers(instanceUrl, token, parsed.data.q)

    return NextResponse.json({ value: items, truncated }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return toClientError(e, { fallback: 'Failed to search Dataverse users', logPrefix: 'dataverse-user-search' })
  }
}
