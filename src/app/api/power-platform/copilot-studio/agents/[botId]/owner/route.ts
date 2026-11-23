import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl, GUID_RE, DATAVERSE_URL_ERROR } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { OWNER_ANNOTATIONS, parseBotOwner } from '@/lib/copilot-studio/agentOwner'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/power-platform/copilot-studio/agents/[botId]/owner?instanceUrl=...
 *
 * Reads the agent's current owner live from Dataverse as the signed-in user.
 * Deliberately uncached: the agent list is cached for minutes and would keep
 * showing the previous owner after a reassignment.
 *
 * Response: { owner: { id, displayName, type } } where `type` is "user" or
 * "team" and `displayName` is null when Dataverse returned no name.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ botId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { botId } = await ctx.params
  if (!botId || !GUID_RE.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId' }, { status: 400 })
  }

  const instanceUrl = new URL(req.url).searchParams.get('instanceUrl')
  if (!instanceUrl || !isValidDataverseUrl(instanceUrl)) {
    return NextResponse.json({ error: DATAVERSE_URL_ERROR }, { status: 400 })
  }

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 502 })
    }

    const base = instanceUrl.replace(/\/$/, '')
    const res = await fetch(`${base}/api/data/v9.2/bots(${botId})?$select=_ownerid_value`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Prefer: `odata.include-annotations="${OWNER_ANNOTATIONS}"`,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    })

    if (res.status === 404) return NextResponse.json({ error: 'Agent not found' }, { status: 404 })
    if (res.status === 401 || res.status === 403) {
      return NextResponse.json({ error: 'You do not have permission to read this agent' }, { status: 403 })
    }
    if (!res.ok) {
      return NextResponse.json({ error: 'Failed to read the agent owner' }, { status: 502 })
    }

    const row = (await res.json()) as Record<string, unknown>
    return NextResponse.json({ owner: parseBotOwner(row) }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to read the agent owner',
      logPrefix: 'copilot-studio/agent-owner',
    })
  }
}
