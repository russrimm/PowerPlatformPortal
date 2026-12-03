import { type NextRequest } from 'next/server'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { authorizeModernAgentRequest, failure, json, modernAgentFailure, readBoundedJson } from '@/lib/copilot-studio/modern-agent-route.server'
import { ValidateBodySchema, type ValidateResponse } from '@/lib/copilot-studio/modern-agent-create-contracts'
import { runModernAgentChecks } from '@/lib/copilot-studio/modern-agent-dataverse.server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * POST /api/power-platform/copilot-studio/modern-agent/validate
 *
 * Read-only dry run for "Create automatically". It reads from the target
 * environment with the signed-in person's delegated token: name collisions,
 * the Copilot Studio table, the publisher, and the person's security roles. It
 * creates, stages, and changes nothing, and returns a fingerprint that the
 * create route requires, so only the reviewed request can be created.
 */
export async function POST(request: NextRequest) {
  const authorized = await authorizeModernAgentRequest(request, '/api/power-platform/copilot-studio/modern-agent/validate')
  if (!authorized.ok) return authorized.response

  const parsed = ValidateBodySchema.safeParse(await readBoundedJson(request))
  if (!parsed.success) return failure('invalid_request', 400)
  const { request: agent } = parsed.data

  try {
    const token = await getDataverseTokenForUser(agent.environment.instanceUrl)
    if (!token) return failure('unavailable', 502)
    const { publisher: _publisher, ...outcome } = await runModernAgentChecks(agent.environment.instanceUrl, token, agent)
    return json(outcome satisfies ValidateResponse)
  } catch (error) {
    return modernAgentFailure(error)
  }
}
