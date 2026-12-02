/**
 * Maps what Microsoft returns into a probe outcome, without keeping any of it.
 *
 * Errors from the token helpers carry raw Entra text (correlation IDs, tenant
 * hints). It is read here only to pick a category and is never copied. The same
 * goes for token claims: only the scope names and directory role IDs that the
 * catalog asks about are looked at, and only a yes or no leaves this file.
 */

import type { ProbeCoverage, ProbeFact, ProbeReason, ProbeStatus } from './types'
import type { StorageReason } from '@/lib/storageHealth/types'

export interface ProbeOutcome {
  status: ProbeStatus
  reason: ProbeReason
  /** Defaults to `complete`. */
  coverage?: ProbeCoverage
  facts?: ProbeFact[]
  storageReason?: StorageReason
}

export const outcome = (
  status: ProbeStatus,
  reason: ProbeReason,
  extra: Pick<ProbeOutcome, 'coverage' | 'facts' | 'storageReason'> = {},
): ProbeOutcome => ({ status, reason, ...extra })

// Entra codes that mean "interactive step-up needed", not "consent missing".
const MFA_CODES = /AADSTS(?:50076|50079|50158|5300[0-9]|50074|50072)|S2S33107/i
const CONSENT_CODES = /AADSTS(?:65001|65004|650052|500011|50013)|has not consented|consent_required/i
const TIMEOUT_NAMES = new Set(['AbortError', 'TimeoutError', 'UpstreamTimeoutError'])
const SESSION_REASONS = new Set(['no_session', 'no_user_token', 'token_expired', 'invalid_grant'])

interface ErrorLike {
  name?: unknown
  message?: unknown
  reason?: unknown
  status?: unknown
  consentRequired?: unknown
  code?: unknown
}

const asErrorLike = (error: unknown): ErrorLike =>
  error && typeof error === 'object' ? (error as ErrorLike) : {}

/**
 * Classifies a failure to obtain a delegated token. MFA is checked first
 * because the shared token helper reports it as a consent failure, and a
 * message can carry both a consent marker and an MFA code.
 */
export function classifyTokenError(error: unknown): ProbeOutcome {
  const like = asErrorLike(error)
  const text = typeof like.message === 'string' ? like.message : ''
  const reason = typeof like.reason === 'string' ? like.reason : ''
  const name = typeof like.name === 'string' ? like.name : ''

  if (TIMEOUT_NAMES.has(name)) return outcome('unavailable', 'timeout')
  if (name === 'TenantAccessError' || like.status === 409) return outcome('unavailable', 'tenant_unsupported')
  if (MFA_CODES.test(text)) return outcome('needs_mfa', 'interaction_required')
  if (like.consentRequired === true || reason === 'consent_required' || CONSENT_CODES.test(text)) {
    return outcome('needs_consent', 'consent_required')
  }
  if (/interaction_required/i.test(text)) return outcome('needs_mfa', 'interaction_required')
  if (SESSION_REASONS.has(reason)) return outcome('unavailable', 'session_expired')
  // The shared contract treats an exchange that failed without a consent signal as a step-up.
  if (reason === 'obo_failed') return outcome('needs_mfa', 'interaction_required')
  return outcome('unavailable', 'token_failed')
}

/** Classifies a transport failure from the read-only HTTP client. */
export function classifyTransportError(error: unknown): ProbeOutcome {
  const name = asErrorLike(error).name
  return outcome('unavailable', typeof name === 'string' && TIMEOUT_NAMES.has(name) ? 'timeout' : 'network_error')
}

/** Classifies an HTTP status from a read-only call. A 2xx is the caller's to turn into a pass. */
export function classifyHttpStatus(status: number): ProbeOutcome {
  if (status === 401) return outcome('unavailable', 'provider_unauthorized')
  if (status === 403) return outcome('needs_role', 'provider_denied')
  if (status === 408 || status === 504) return outcome('unavailable', 'timeout')
  if (status === 429) return outcome('unavailable', 'throttled')
  if (status >= 500) return outcome('unavailable', 'service_error')
  return outcome('unavailable', 'unexpected_response')
}

export interface TokenClaims {
  /** The organization the token was issued for. Compared, never emitted. */
  tenantId: string | null
  scopes: string[] | null
  directoryRoles: string[] | null
}

/**
 * Reads the few claims Setup verification compares. The signature is not
 * verified: the token comes straight from Microsoft's token endpoint through the
 * shared helpers, and the result only selects a status, never an authorization.
 */
export function readTokenClaims(token: string): TokenClaims {
  const empty: TokenClaims = { tenantId: null, scopes: null, directoryRoles: null }
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return empty
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
    const strings = (value: unknown): string[] | null =>
      Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : null
    return {
      tenantId: typeof payload.tid === 'string' ? payload.tid.toLowerCase() : null,
      scopes: typeof payload.scp === 'string' ? payload.scp.split(' ').filter(Boolean) : null,
      directoryRoles: strings(payload.wids),
    }
  } catch {
    return empty
  }
}

/** One fact per expected scope. `unknown` when the token does not list scopes at all. */
export function scopeFacts(claims: TokenClaims, names: readonly string[]): ProbeFact[] {
  return names.map(label => ({
    label,
    value: claims.scopes === null ? 'unknown' : claims.scopes.includes(label) ? 'granted' : 'not granted',
  }))
}
