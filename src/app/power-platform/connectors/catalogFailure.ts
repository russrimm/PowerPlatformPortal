import { accessStateForCause, resolveAccessState, type AccessState } from '@/lib/accessState'

const SUBJECT = 'the connector catalog'

function fieldsOf(error: unknown): Record<string, unknown> {
  return error && typeof error === 'object' ? (error as Record<string, unknown>) : {}
}

/**
 * Turns a failed catalog request into a shared access state. The shared `fetcher` throws an error that
 * carries the status, the response body as JSON text in `info`, and the consent flags, so the body is
 * rebuilt from those and the server's own codes decide the cause. A failure that is not an access
 * problem, including a network error, is shown as "could not be read right now", never as a missing role.
 */
export function accessStateForCatalogError(error: unknown): AccessState {
  const fields = fieldsOf(error)
  let body: Record<string, unknown> = {}
  if (typeof fields.info === 'string') {
    try {
      const parsed: unknown = JSON.parse(fields.info)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
    } catch {
      body = {}
    }
  }
  for (const flag of ['consentRequired', 'interactionRequired', 'notConfigured', 'requiresAuth']) {
    if (fields[flag] === true) body[flag] = true
  }
  if (Array.isArray(fields.requiredScopes)) body.requiredScopes = fields.requiredScopes

  const status = typeof fields.status === 'number' ? fields.status : undefined
  return resolveAccessState({ status, body }, { subject: SUBJECT, canRetry: true })
    ?? accessStateForCause({ cause: 'service_unavailable' }, { subject: SUBJECT, canRetry: true })
}

export function emptyCatalogState(): AccessState {
  return accessStateForCause({ cause: 'no_data' }, { subject: SUBJECT })
}
