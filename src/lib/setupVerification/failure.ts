import type { AccessState } from '@/lib/accessState'
import { resolveAccessState } from '@/lib/accessState'

const CSRF_REASONS = new Set(['missing-origin', 'origin-mismatch', 'missing-token', 'missing-cookie', 'invalid-token'])

export interface RunFailure {
  /** The shared explanation, when the server's answer maps to one. */
  access: AccessState | null
  /** A fixed sentence otherwise. */
  message: string
}

const asFields = (body: unknown): Record<string, unknown> =>
  body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}

/**
 * Turns a failed run request into fixed wording. The server's own `error` text
 * is never shown: the cause is read from the status, the `code` and the
 * `reason` it sends, so a message cannot carry anything the server did not
 * mean to expose.
 */
export function describeRunFailure(status: number, body: unknown, retryAfterSeconds: number | null): RunFailure {
  const fields = asFields(body)
  const access = resolveAccessState({ status, body }, { subject: 'setup verification' })
  if (access) return { access, message: access.summary }

  const code = typeof fields.code === 'string' ? fields.code : undefined
  const reason = typeof fields.reason === 'string' ? fields.reason : undefined
  if (status === 403 && code === 'tenant_not_authorized') {
    return {
      access: null,
      message: 'The selected tenant is not registered, or your role in it does not allow this. Switch to the organization you signed in to, or ask an administrator of this portal to register it. No check ran.',
    }
  }
  if (status === 403 && reason && CSRF_REASONS.has(reason)) {
    return {
      access: null,
      message: 'The request did not pass the portal\'s origin check, so no check ran. Open the portal at the exact address configured in AUTH_URL, reload the page and try again.',
    }
  }
  if (status === 429) {
    const wait = retryAfterSeconds && retryAfterSeconds > 0 ? ` Try again in ${retryAfterSeconds} seconds.` : ' Try again shortly.'
    return {
      access: null,
      message: (code === 'run_in_progress'
        ? 'A verification run is already in progress.'
        : 'A verification was started a moment ago.') + wait,
    }
  }
  return { access: null, message: `The verification could not run (HTTP ${status}). Try again; if it keeps failing, ask your portal operator to check the server log.` }
}
