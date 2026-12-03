import { type NextRequest } from 'next/server'
import { AiEndpointError } from '@/lib/aiEndpoint'
import { authorizeModernAgentRequest, json, modernAgentFailure, readBoundedJson } from '@/lib/copilot-studio/modern-agent-route.server'
import { DraftBodySchema, DraftUnavailableError, draftModernAgentDetails } from '@/lib/copilot-studio/modern-agent-draft.server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const NOT_CONFIGURED = 'AI is not configured for this portal, so nothing was sent. You can still write the details yourself or use the defaults.'

/**
 * POST /api/power-platform/copilot-studio/modern-agent/draft
 *
 * Optional, person-triggered. Sends the agent name and purpose to the
 * administrator-configured Azure AI endpoint, never to any other host, and
 * returns suggested details for the person to review and edit. It fails closed
 * with "AI not configured" when no endpoint is set.
 */
export async function POST(request: NextRequest) {
  const authorized = await authorizeModernAgentRequest(request, '/api/power-platform/copilot-studio/modern-agent/draft')
  if (!authorized.ok) return authorized.response
  const parsed = DraftBodySchema.safeParse(await readBoundedJson(request))
  if (!parsed.success) return json({ error: 'Enter a name and a purpose first.', code: 'invalid_request' }, 400)
  try {
    return json({ draft: await draftModernAgentDetails(parsed.data) })
  } catch (error) {
    if (error instanceof AiEndpointError || (error instanceof DraftUnavailableError && error.code === 'not_configured')) {
      return json({ error: NOT_CONFIGURED, code: 'ai_not_configured' }, 503)
    }
    if (error instanceof DraftUnavailableError) {
      return json({
        error: error.code === 'unusable'
          ? 'The AI service returned a draft that could not be used. Nothing was changed. Try again, or use the defaults.'
          : 'The AI service did not respond. Nothing was changed. Try again, or use the defaults.',
        code: error.code === 'unusable' ? 'ai_unusable' : 'ai_failed',
      }, 502)
    }
    return modernAgentFailure(error)
  }
}
