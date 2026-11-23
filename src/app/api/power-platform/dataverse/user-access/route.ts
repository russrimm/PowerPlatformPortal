import { NextRequest, NextResponse } from 'next/server'

import { UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getDataverseUserAccess } from '@/lib/dataverse/userAccess'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { UserAccessQuerySchema } from '@/lib/schemas/dataverseUserAccess'
import { normalizeDataverseUrl } from '@/lib/validators'

/**
 * GET /api/power-platform/dataverse/user-access?instanceUrl=...&userId=...
 *
 * Read-only view of a user's effective Dataverse access: direct roles, roles
 * inherited from owner and Entra group teams, team memberships, explicit record
 * shares, and field security profiles. Every section carries its own status.
 * Not cached: an access review must reflect the current assignments.
 */
export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const parsed = UserAccessQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams))
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      )
    }

    const instanceUrl = normalizeDataverseUrl(parsed.data.instanceUrl) as string
    const token = await getUserDataverseToken(instanceUrl)
    const result = await getDataverseUserAccess(instanceUrl, token, parsed.data.userId)
    if (!result) {
      return NextResponse.json({ error: 'That user was not found in this environment.' }, { status: 404 })
    }

    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return toClientError(e, { fallback: 'Failed to load Dataverse user access', logPrefix: 'dataverse-user-access' })
  }
}
