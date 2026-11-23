import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { buildDebugReport } from '@/lib/copilot-studio/debugger'
import { loadComponentsForDebug, loadTranscriptForDebug } from '@/lib/copilot-studio/debugger/dataverse'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { createLogger } from '@/lib/logger'
import { GuidSchema } from '@/lib/schemas/primitives'
import { logSensitiveActionSuccess } from '@/lib/securityAudit'
import { dataverseUrlSchema, normalizeDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

const log = createLogger('[Agent Debugger]')

const BodySchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
    // GuidSchema, not z.uuid(): Dataverse row IDs are GUID-shaped but not
    // always RFC 4122 by content.
    botId: GuidSchema,
    transcriptId: GuidSchema,
    environmentId: z.string().trim().regex(/^[A-Za-z0-9-]{1,64}$/).optional(),
  })
  .strict()

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * POST /api/power-platform/copilot-studio/debugger
 *
 * Builds a step-by-step debug report (sessions, turns, timed plan steps,
 * arguments, observations, and recommendations) for one Copilot Studio
 * conversation transcript. Dataverse is read with the caller's delegated
 * token, so Dataverse security roles decide which transcripts are readable.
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
        { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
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

    const [transcript, componentResult] = await Promise.all([
      loadTranscriptForDebug(instanceUrl, body.botId, body.transcriptId, token),
      loadComponentsForDebug(instanceUrl, body.botId, token),
    ])

    if (!transcript) {
      return NextResponse.json(
        { error: 'Transcript not found for this agent.' },
        { status: 404, headers: NO_STORE },
      )
    }

    const report = buildDebugReport(transcript.activities, {
      source: 'dataverse',
      transcriptId: transcript.transcriptId,
      components: componentResult.components,
      batchCount: transcript.batchCount,
      warnings: [...transcript.warnings, ...(componentResult.warning ? [componentResult.warning] : [])],
    })

    // Step arguments and observations can contain end-user content, so each
    // debug view is recorded even though it is a read.
    await logSensitiveActionSuccess({
      request: req,
      requirePersistence: true,
      session,
      operation: 'copilotStudio.transcript.debug',
      service: 'dataverse',
      targetType: 'conversationtranscript',
      targetId: transcript.transcriptId,
      details: {
        resourceType: 'bot',
        resourceId: body.botId,
        ...(body.environmentId ? { environmentId: body.environmentId } : {}),
      },
    })

    log.debug('Built debug report: %d turns, %d steps', report.turns.length, report.timeline.totalSteps)

    return NextResponse.json(report, { headers: NO_STORE })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Could not build the debug report for this conversation.',
      logPrefix: 'Agent Debugger',
    })
  }
}
