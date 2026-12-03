import { type NextRequest } from 'next/server'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'
import { authorizeModernAgentRequest, failure, json, modernAgentFailure, readBoundedJson } from '@/lib/copilot-studio/modern-agent-route.server'
import { StatusBodySchema, type ImportStatusResponse } from '@/lib/copilot-studio/modern-agent-create-contracts'
import { readModernAgentImport, DataverseError } from '@/lib/copilot-studio/modern-agent-dataverse.server'
import { createLockKey, readCreateLockHolder, releaseCreateLock } from '@/lib/copilot-studio/modern-agent-create-lock.server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * POST /api/power-platform/copilot-studio/modern-agent/status
 *
 * Reads the import job once and reports it. The browser polls this route, so a
 * refreshed page or another tab can pick the job up again without submitting
 * anything. Success is reported only after the asyncoperation completed and the
 * agent was read back from the environment. A Retry-After hint from Dataverse
 * is passed on as `retryAfterSeconds`.
 */
export async function POST(request: NextRequest) {
  const authorized = await authorizeModernAgentRequest(request, '/api/power-platform/copilot-studio/modern-agent/status')
  if (!authorized.ok) return authorized.response
  const { session, tenantId, userId } = authorized.auth

  const parsed = StatusBodySchema.safeParse(await readBoundedJson(request))
  if (!parsed.success) return failure('invalid_request', 400)
  const { operation } = parsed.data

  try {
    const token = await getDataverseTokenForUser(operation.instanceUrl)
    if (!token) return failure('unavailable', 502)
    const status: ImportStatusResponse = await readModernAgentImport(token, operation)
    if (status.state !== 'running') await recordFinish(request, session, tenantId, userId, operation, status)
    return json(status)
  } catch (error) {
    if (error instanceof DataverseError && error.kind === 'not_found') return failure('job_not_found', 404)
    return modernAgentFailure(error)
  }
}

/**
 * Records the outcome once, by the request that finds the job still holding the
 * person's lock; later polls of a finished job only read.
 */
async function recordFinish(
  request: NextRequest,
  session: Parameters<typeof logSensitiveActionSuccess>[0]['session'],
  tenantId: string,
  userId: string,
  operation: { instanceUrl: string; environmentId: string; schemaName: string; asyncOperationId: string },
  status: Exclude<ImportStatusResponse, { state: 'running' }>,
) {
  const key = createLockKey(tenantId, userId)
  const holder = await readCreateLockHolder(key)
  if (!holder || !holder.includes(operation.asyncOperationId)) return
  await releaseCreateLock(key)
  const audit = {
    request, session, tenantId, service: 'power-platform', targetType: 'copilot_agent', requirePersistence: true,
    operation: 'powerplatform.copilotStudio.modernAgent.createFinished',
    details: {
      instanceHost: new URL(operation.instanceUrl).host, environmentId: operation.environmentId, solutionName: operation.schemaName,
      status: status.state === 'succeeded' ? 'succeeded' : 'failed',
      ...(status.state === 'succeeded' ? { createdId: status.agent.botId } : { reason: status.reason }),
    },
  } as const
  try {
    if (status.state === 'succeeded') await logSensitiveActionSuccess({ ...audit, targetId: status.agent.botId })
    else await logSensitiveActionFailure({ ...audit, targetId: operation.schemaName, error: { statusCode: 422 } })
  } catch {
    // The lock is already released and the import is final, so this only needs to be visible to operators.
    logger.error('Modern agent create completion audit could not be persisted.')
  }
}
