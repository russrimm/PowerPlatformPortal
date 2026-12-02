import { safeErrorCode } from './validation'
import { getSection, noAccessNote, notProvisionedNote, unavailableNote, type SectionDefinition } from './registry'
import type { PurviewSectionId, SectionStatus } from './types'

/**
 * Classification of a failed Purview call. Upstream 401/403 mean "your Purview
 * role does not allow this", never "your portal session expired": mapping them
 * to a section status keeps the browser's shared 401 recovery for real portal
 * session loss only.
 */

export type UpstreamFailureKind = 'http' | 'dns' | 'timeout' | 'network' | 'redirect' | 'too_large' | 'bad_body'

export interface UpstreamFailure {
  kind: UpstreamFailureKind
  httpStatus: number | null
  errorCode: string | null
}

/** Reads a short error code from the body shapes Purview uses; message text is never read. */
export function extractErrorCode(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const fields = body as Record<string, unknown>
  const nested = fields.error && typeof fields.error === 'object' ? (fields.error as Record<string, unknown>) : null
  return (
    safeErrorCode(nested?.code) ??
    safeErrorCode(fields.code) ??
    safeErrorCode(fields.errorCode) ??
    (typeof fields.error === 'string' ? safeErrorCode(fields.error) : null)
  )
}

export function statusForFailure(failure: UpstreamFailure): SectionStatus {
  if (failure.kind === 'dns') return 'not_provisioned'
  if (failure.kind !== 'http') return 'unavailable'
  if (failure.httpStatus === 401 || failure.httpStatus === 403) return 'no_access'
  if (failure.httpStatus === 404) return 'not_provisioned'
  return 'unavailable'
}

function describeUnavailable(failure: UpstreamFailure): string | undefined {
  switch (failure.kind) {
    case 'timeout': return 'timed out'
    case 'network': return 'network error'
    case 'redirect': return 'unexpected redirect'
    case 'too_large': return 'response too large'
    case 'bad_body': return 'unreadable response'
    default: break
  }
  if (failure.httpStatus === 429) return 'Purview is throttling requests'
  if (failure.httpStatus === 400) return 'Purview rejected the request'
  if (failure.httpStatus && failure.httpStatus >= 500) return `Purview returned HTTP ${failure.httpStatus}`
  return failure.httpStatus ? `HTTP ${failure.httpStatus}` : undefined
}

export function noteForFailure(section: SectionDefinition, failure: UpstreamFailure): string {
  switch (statusForFailure(failure)) {
    case 'no_access': return noAccessNote(section)
    case 'not_provisioned': return notProvisionedNote(section)
    default: return unavailableNote(section, describeUnavailable(failure))
  }
}

export function noteForSectionId(id: PurviewSectionId, failure: UpstreamFailure): string {
  return noteForFailure(getSection(id), failure)
}

/** Merges several failures from one section: any refusal wins over an outage, so an access gap is never hidden. */
export function worstStatus(statuses: SectionStatus[]): SectionStatus {
  for (const candidate of ['no_access', 'not_provisioned', 'unavailable'] as const) {
    if (statuses.includes(candidate)) return candidate
  }
  return statuses.includes('available') ? 'available' : 'empty'
}
