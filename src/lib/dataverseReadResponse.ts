import { toClientError } from '@/lib/api-errors'
import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { classifyDataverseReadFailure, describeFailureForLog } from '@/lib/dataverseFailure'
import { logger } from '@/lib/logger'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

const REAUTH_MESSAGE = 'Dataverse did not accept the sign-in for this environment. Sign in again and retry.'
const UNAVAILABLE_MESSAGE =
  'Dataverse returned an error or did not respond, so this data could not be read. Try again in a few minutes.'

export interface DataverseReadFailureOptions {
  /** Log prefix, for example `environment-variables`. */
  logPrefix: string
  /** Fixed sentence for a 403, naming the role to ask for. Under 300 characters. */
  forbiddenMessage: string
  /** Role name reported as `requiredRole` on a 403. */
  requiredRole?: string
}

/**
 * Answer a failed delegated Dataverse read with a fixed, actionable body chosen
 * from the status alone. The upstream message and body are never logged or
 * returned because they can name users, roles and records. A missing delegated
 * grant keeps the shared consent shape so the sign-in recovery still works.
 */
export function dataverseReadFailureResponse(error: unknown, options: DataverseReadFailureOptions): Response {
  if (isDelegatedAuthRequiredError(error)) {
    // The original message can carry raw AADSTS text, so only its vetted fields are kept.
    const safe = new DelegatedAuthRequiredError(error.reason, undefined, error.requiredScopes, error.clientDetail)
    return toClientError(safe, { logPrefix: options.logPrefix })
  }

  const failure = classifyDataverseReadFailure(error)
  logger.warn(`[${options.logPrefix}] Read failed (${describeFailureForLog(failure, error)})`)

  switch (failure.kind) {
    case 'forbidden':
      return Response.json(
        {
          error: options.forbiddenMessage,
          code: 'dataverse_role_required',
          ...(options.requiredRole ? { requiredRole: options.requiredRole } : {}),
          permissionError: true,
        },
        { status: 403, headers: NO_STORE },
      )
    case 'reauth_required':
      return Response.json({ error: REAUTH_MESSAGE, requiresAuth: true }, { status: 401, headers: NO_STORE })
    default:
      return Response.json({ error: UNAVAILABLE_MESSAGE, code: 'dataverse_unavailable' }, { status: 502, headers: NO_STORE })
  }
}
