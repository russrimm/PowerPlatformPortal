import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  findTranscriptById,
  findTranscriptsByConversationId,
} from '@/lib/copilot-studio/debugger/dataverse'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { GuidSchema } from '@/lib/schemas/primitives'
import { logSensitiveActionSuccess } from '@/lib/securityAudit'
import { dataverseUrlSchema, GUID_RE, normalizeDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

/**
 * Bot Framework conversation IDs are opaque. Teams IDs contain `:`, `@`, and
 * `;`, so the allowed set is broad, but quotes, whitespace, and control
 * characters are rejected before the value reaches an OData literal.
 */
const ConversationIdSchema = z.string().trim().regex(/^[A-Za-z0-9._:@|;=+/-]{1,200}$/)

const BodySchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
    botId: GuidSchema,
    id: ConversationIdSchema,
    days: z.number().int().min(1).max(30).default(30),
  })
  .strict()

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * POST /api/power-platform/copilot-studio/debugger/lookup
 *
 * Resolves a transcript ID or a conversation ID (as shown in Copilot Studio's
 * activity view) to the agent's conversation transcript rows. Only IDs and
 * creation times are returned.
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  let body: z.infer<typeof BodySchema>
  try {
    const parsed = BodySchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Enter a valid transcript ID or conversation ID.', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      )
    }
    body = parsed.data
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const instanceUrl = normalizeDataverseUrl(body.instanceUrl)
  if (!instanceUrl) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json(
        { error: 'Could not get access to this Dataverse environment. Try again, or sign out and back in.' },
        { status: 502, headers: NO_STORE },
      )
    }

    let response: { matches: Array<{ transcriptId: string; createdOn?: string }>; capped: boolean; matchedBy: 'transcriptId' | 'conversationId' }
    const direct = GUID_RE.test(body.id) ? await findTranscriptById(instanceUrl, body.botId, body.id, token) : null
    if (direct) {
      response = { matches: [direct], capped: false, matchedBy: 'transcriptId' }
    } else {
      const since = new Date(Date.now() - body.days * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
      const result = await findTranscriptsByConversationId(instanceUrl, body.botId, body.id, since, token)
      response = { ...result, matchedBy: 'conversationId' }
    }

    // Every search reads transcript data server-side, so no result is returned
    // unless the record of who searched which agent is persisted.
    await logSensitiveActionSuccess({
      request: req,
      requirePersistence: true,
      session,
      operation: 'copilotStudio.transcript.lookup',
      service: 'dataverse',
      targetType: 'bot',
      targetId: body.botId,
      details: {
        resourceType: 'bot',
        resourceId: body.botId,
        action: response.matchedBy,
        affectedCount: response.matches.length,
      },
    })

    return NextResponse.json({ ...response, days: body.days }, { headers: NO_STORE })
  } catch (error) {
    return toClientError(error, {
      fallback: 'The conversation could not be looked up.',
      logPrefix: 'Agent Debugger lookup',
    })
  }
}
