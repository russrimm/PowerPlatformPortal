import { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { handleAnalyzeInstructions } from '@/lib/agents/analyzeInstructions'

export const runtime = 'nodejs'

/**
 * POST /api/agents/analyze-instructions
 *
 * Analyzes any AI agent's system instructions/prompt against LLM prompting
 * best practices. Platform-agnostic: works for Copilot Studio agents, Azure
 * AI Foundry agents, Microsoft 365 declarative agents, or any other agent
 * surface that exposes a system prompt. Uses Azure OpenAI when configured,
 * with a fallback to GitHub Models.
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
