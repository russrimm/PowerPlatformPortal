import { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { handleAnalyzeInstructions } from '@/lib/agents/analyzeInstructions'

export const runtime = 'nodejs'

/**
 * POST /api/power-platform/copilot-studio/analyze-instructions
 *
 * @deprecated Prefer the platform-agnostic `/api/agents/analyze-instructions`
 * route for new code. Kept here so existing bookmarks/integrations keep
 * working; both routes delegate to the same shared implementation.
 *
 * Body:
 *   { instructions: string, agentName?: string, modelName?: string, fieldLabel?: string }
 *
 * Response:
 *   { analysis: { verdict, summary, strengths[], improvements[], rewrite? }, model }
 */
export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  return handleAnalyzeInstructions(request)
}
