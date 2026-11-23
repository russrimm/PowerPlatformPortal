/**
 * Classification of Auth.js failures that are a normal consequence of an
 * expired or abandoned sign-in rather than a server fault.
 *
 * `InvalidCheck` is raised when the callback cannot find or parse the PKCE
 * verifier, state, or nonce cookie. That happens when a user returns from
 * Microsoft after the short-lived check cookie expired, opened the callback in
 * another browser or tab, or re-used a stale sign-in URL. The remedy is to
 * start sign-in again; a stack trace adds no diagnostic value.
 */

const MAX_CAUSE_DEPTH = 4

/** Returns the Auth.js `InvalidCheck` error in the cause chain, if any. */
export function findInvalidCheckError(error: unknown): { type: string; message: string } | null {
  let current: unknown = error
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH && current != null; depth++) {
    if (typeof current !== 'object') return null
    const candidate = current as { type?: unknown; message?: unknown; cause?: unknown }
    if (candidate.type === 'InvalidCheck') {
      return {
        type: 'InvalidCheck',
        message: typeof candidate.message === 'string' ? candidate.message : '',
      }
    }
    current = candidate.cause
  }
  return null
}

/**
 * One-line, stack-free summary for an expected sign-in failure. The deepest
 * message is preferred because it names the missing check (for example the
 * PKCE cookie). Returns null when the error is not an expected sign-in failure.
 */
export function summarizeExpectedAuthFailure(error: unknown): string | null {
  const invalidCheck = findInvalidCheckError(error)
  if (!invalidCheck) return null

  let deepest = invalidCheck.message
  let current: unknown = (error as { cause?: unknown } | null)?.cause
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null && typeof current === 'object'; depth++) {
    const candidate = current as { type?: unknown; message?: unknown; cause?: unknown }
    if (candidate.type === 'InvalidCheck' && typeof candidate.message === 'string') {
      deepest = candidate.message
    }
    current = candidate.cause
  }

  const detail = deepest.split('. Read more at')[0].trim()
  return `Sign-in could not be completed (${detail || 'InvalidCheck'}); the user must start sign-in again.`
}
