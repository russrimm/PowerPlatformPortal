import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { GUID_RE, isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

class BotConfigUpstreamError extends Error {
  constructor(readonly status: number) {
    super(`Dataverse request failed (${status})`)
    this.name = 'BotConfigUpstreamError'
  }
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(req.url)
  const instanceUrl = searchParams.get('instanceUrl')
  const botId = searchParams.get('botId')

  if (!instanceUrl || !botId) {
    return NextResponse.json({ error: 'instanceUrl and botId are required' }, { status: 400 })
  }

  if (!isValidDataverseUrl(instanceUrl)) {
    return NextResponse.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
  }

  // botId becomes a path segment (`bots(<id>)`), so anything but a GUID could rewrite the request.
  if (!GUID_RE.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId. Expected a GUID.' }, { status: 400 })
  }

  try {
    const data = await cache5min(
      scopeCacheKey(`copilot-studio:bot-config:${instanceUrl}:${botId}`, session),
      async () => {
        const token = await getDataverseTokenForUser(instanceUrl)
        if (!token) throw new Error('Failed to acquire Dataverse token')

        const base = instanceUrl.replace(/\/$/, '')
        const url = `${base}/api/data/v9.2/bots(${botId})?$select=configuration,template`
        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
          },
        })

        if (!res.ok) throw new BotConfigUpstreamError(res.status)

        const json = await res.json() as { configuration?: string; template?: string }
        return {
          configuration: json.configuration ?? null,
          template: json.template ?? null,
        }
      },
    )
    return NextResponse.json(data)
  } catch (error) {
    // A Dataverse denial or missing record is not a server fault, and should not read as one.
    if (error instanceof BotConfigUpstreamError) {
      if (error.status === 401 || error.status === 403) {
        return NextResponse.json(
          { error: 'You do not have permission to read this agent in Dataverse.' },
          { status: 403 },
        )
      }
      if (error.status === 404) {
        return NextResponse.json({ error: 'Agent not found in this environment.' }, { status: 404 })
      }
    }
    return toClientError(error, {
      fallback: 'Failed to load bot configuration',
      logPrefix: 'Bot Config',
    })
  }
}
