import { type NextRequest } from 'next/server'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'
import {
  authorizeModernAgentRequest, failure, json, modernAgentFailure, readBoundedJson,
} from '@/lib/copilot-studio/modern-agent-route.server'
import {
  CreateBodySchema, OperationSchema, POLL_DEFAULT_SECONDS, type CreateStartedResponse, type ModernAgentOperation,
} from '@/lib/copilot-studio/modern-agent-create-contracts'
import { DataverseError, fingerprintRequest, runModernAgentChecks, startModernAgentImport } from '@/lib/copilot-studio/modern-agent-dataverse.server'
import { acquireCreateLock, createLockKey, releaseCreateLock, setCreateLockHolder } from '@/lib/copilot-studio/modern-agent-create-lock.server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const ROUTE = '/api/power-platform/copilot-studio/modern-agent/create'

/**
 * POST /api/power-platform/copilot-studio/modern-agent/create
 *
 * Creates the reviewed modern agent in the target environment by importing an
 * unmanaged solution (Dataverse ImportSolutionAsync, the documented route behind
 * `pac solution import`). It returns as soon as Dataverse accepts the job; the
 * status route follows the job to completion.
 *
 * Order matters: authentication, `portal.write`, CSRF, rate limit and tenant
 * scope first; the reviewed fingerprint and one-in-flight lock next; a fresh
 * server-side dry run; then the audit record, which is REQUIRED and written
 * before anything is uploaded; and only then the import. No existing agent or
 * solution is overwritten or deleted.
 */
export async function POST(request: NextRequest) {
  const authorized = await authorizeModernAgentRequest(request, ROUTE)
  if (!authorized.ok) return authorized.response
  const { session, tenantId, userId } = authorized.auth

  const parsed = CreateBodySchema.safeParse(await readBoundedJson(request))
  if (!parsed.success) return failure('invalid_request', 400)
  const { request: agent, fingerprint } = parsed.data
  if (fingerprintRequest(agent) !== fingerprint) return failure('review_changed', 409)

  const instanceUrl = agent.environment.instanceUrl
  const lockKey = createLockKey(tenantId, userId)
  const lock = await acquireCreateLock(lockKey)
  if (!lock.acquired) {
    let operation: ModernAgentOperation | undefined
    try {
      const resumed = OperationSchema.safeParse(JSON.parse(lock.holder))
      if (resumed.success) operation = resumed.data
    } catch {
      operation = undefined
    }
    return failure('create_in_progress', 409, operation ? { operation } : {})
  }

  let importAccepted = false
  let writeStarted = false
  const audit = {
    request, session, tenantId, service: 'power-platform', targetType: 'copilot_agent', targetId: agent.schemaName,
    requirePersistence: true,
  } as const
  // Names, instructions and the owner are free text and are never recorded.
  const details = {
    instanceHost: new URL(instanceUrl).host, environmentId: agent.environment.environmentId,
    solutionName: agent.schemaName, aiModel: agent.model, language: agent.language,
  }
  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) return failure('unavailable', 502)

    const outcome = await runModernAgentChecks(instanceUrl, token, agent)
    if (!outcome.ok || !outcome.publisher) {
      return failure('checks_failed', 409, { checks: outcome.checks })
    }

    try {
      await logSensitiveActionSuccess({
        ...audit, operation: 'powerplatform.copilotStudio.modernAgent.createRequested', details: { ...details, status: 'requested' },
      })
    } catch {
      logger.error('Modern agent create request audit could not be persisted.')
      return failure('audit_unavailable', 503, { auditUnavailable: true })
    }

    let handle: { asyncOperationId: string; importJobId: string }
    try {
      writeStarted = true
      handle = await startModernAgentImport(instanceUrl, token, agent, outcome.publisher)
    } catch (error) {
      const unconfirmed = error instanceof DataverseError && error.outcomeUnknown
      try {
        await logSensitiveActionFailure({
          ...audit, operation: 'powerplatform.copilotStudio.modernAgent.createFinished', error,
          details: { ...details, status: unconfirmed ? 'unknown' : 'failed', indeterminate: unconfirmed, reason: 'import-request' },
        })
      } catch {
        logger.error('Modern agent create failure audit could not be persisted.')
      }
      return modernAgentFailure(error, { writeStarted: true })
    }

    const operation: ModernAgentOperation = {
      instanceUrl, environmentId: agent.environment.environmentId, schemaName: agent.schemaName, ...handle,
    }
    importAccepted = true
    await setCreateLockHolder(lockKey, JSON.stringify(operation))
    let auditWarning = false
    try {
      await logSensitiveActionSuccess({
        ...audit, operation: 'powerplatform.copilotStudio.modernAgent.createAccepted', details: { ...details, status: 'accepted' },
      })
    } catch {
      auditWarning = true
      logger.error('Modern agent create acceptance audit could not be persisted.')
    }
    // The import is already running, so a missing follow-up record must not invite a second submission.
    return json({
      state: 'running', operation, retryAfterSeconds: POLL_DEFAULT_SECONDS, ...(auditWarning ? { auditWarning: true } : {}),
    } satisfies CreateStartedResponse, 202)
  } catch (error) {
    return modernAgentFailure(error, { writeStarted })
  } finally {
    // Held only while an import is running; any other exit frees the person to try again.
    if (!importAccepted) await releaseCreateLock(lockKey)
  }
}
