/**
 * Classifies a failed delegated Dataverse read so a route can answer with a
 * fixed, actionable message instead of a generic failure.
 *
 * Dataverse evaluates the signed-in user's own security roles, so a 403 means
 * the user lacks a privilege, not that the portal is misconfigured. A failure
 * is described only by its HTTP status and the Dataverse hex error code (for
 * example `0x80040220`). The error message and body are never read into a log
 * line or a response, because they can name users, roles and records.
 */

export type DataverseReadFailureKind = 'forbidden' | 'reauth_required' | 'not_applicable' | 'unavailable'

export interface DataverseReadFailure {
  kind: DataverseReadFailureKind
  /** The upstream HTTP status, or null when there was no response (network failure, timeout, no token). */
  status: number | null
  /** The Dataverse hex error code, when the body carried one. */
  code: string | null
}

const HEX_ERROR_CODE = /^0x[0-9a-f]{8}$/i

export function dataverseHttpStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' ? status : null
}

/** The Dataverse error code, never the message, which can name users and roles. */
export function dataverseErrorCode(error: unknown): string | null {
  const body = (error as { body?: unknown } | null)?.body
  if (typeof body !== 'string') return null
  try {
    const code = (JSON.parse(body) as { error?: { code?: unknown } }).error?.code
    return typeof code === 'string' && HEX_ERROR_CODE.test(code) ? code : null
  } catch {
    return null
  }
}

export function classifyDataverseReadFailure(error: unknown): DataverseReadFailure {
  const status = dataverseHttpStatus(error)
  const code = dataverseErrorCode(error)
  if (status === 403) return { kind: 'forbidden', status, code }
  if (status === 401) return { kind: 'reauth_required', status, code }
  if (status === 404) return { kind: 'not_applicable', status, code }
  return { kind: 'unavailable', status, code }
}

/** Log text that carries only the status and Dataverse code, for example `403 0x80040220`. */
export function describeFailureForLog(failure: DataverseReadFailure, error: unknown): string {
  // A non-HTTP failure is identified by its class name alone, such as TimeoutError.
  const name = (error as { name?: unknown } | null)?.name
  const fallback = typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'no response'
  return `${failure.status ?? fallback}${failure.code ? ` ${failure.code}` : ''}`
}
