import { forceSignout } from '@/lib/authClient'
import { describeClientApiError } from '@/lib/clientApiError'

/**
 * Shared browser-side handling for an API response or thrown error that may be
 * an authentication problem.
 *
 * Page code used to react to a 401 by navigating straight to
 * `/api/auth/signin` (which this app redirects to the home page, dropping the
 * return path and racing the global recovery in `csrf-client.ts`) or to
 * `/api/auth/signout` (which opens the "Are you sure you want to sign out?"
 * page, whose button ends the whole Microsoft session). It also treated every
 * 401 as an expired portal session, although a 401 that carries
 * `consentRequired` or `interactionRequired` is a resource-level gap that
 * signing in to the portal again cannot fix.
 *
 * Use {@link classifyAuthFailure} to tell those cases apart and
 * {@link recoverPortalSession} for the one that really is session expiry.
 */

export type AuthFailureKind = 'session' | 'consent' | 'interaction'

export interface AuthFailure {
  kind: AuthFailureKind
  /** Plain-language text for the failure; never a machine code. */
  message: string
}

type ErrorFields = Record<string, unknown>

function asFields(value: unknown): ErrorFields {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ErrorFields) : {}
}

function firstString(...candidates: unknown[]): string | undefined {
  return candidates.find((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0)
}

/**
 * Classifies a failed API response. `body` is the parsed JSON body or an error
 * thrown by the shared `fetcher`, which carries the same flags.
 *
 * Returns `null` when the failure is not an authentication problem, including
 * the separate device-code and Azure DevOps identities that a portal sign-in
 * cannot refresh.
 */
export function classifyAuthFailure(
  status: number | undefined,
  body: unknown,
  subject: string,
): AuthFailure | null {
  const fields = asFields(body)

  if (fields.consentRequired === true || fields.interactionRequired === true) {
    const described = describeClientApiError(
      {
        status,
        details: firstString(fields.details),
        consentRequired: fields.consentRequired === true,
        interactionRequired: fields.interactionRequired === true,
      },
      subject,
    )
    return { kind: described.kind === 'consent' ? 'consent' : 'interaction', message: described.message }
  }

  if (fields.requiresDeviceAuth === true || fields.requiresDevOpsAuth === true) return null

  if (status === 401 || fields.requiresAuth === true || fields.error === 'reauth_required') {
    return { kind: 'session', message: 'Your sign-in has expired. Sign in again to continue.' }
  }
  return null
}

/**
 * Plain-language message for a failed API response, for display in a panel or
 * modal. Route-provided sentences are kept; machine codes such as
 * `reauth_required`, oversized or raw upstream payloads, and bare status text
 * are replaced with an actionable message.
 */
export function describeFailureMessage(status: number | undefined, body: unknown, subject: string): string {
  const fields = asFields(body)
  return describeClientApiError(
    {
      status,
      details: firstString(fields.details, fields.message, fields.error),
      consentRequired: fields.consentRequired === true,
      interactionRequired: fields.interactionRequired === true,
      requiresDeviceAuth: fields.requiresDeviceAuth === true,
      requiresDevOpsAuth: fields.requiresDevOpsAuth === true,
    },
    subject,
  ).message
}

/**
 * The current page as a same-origin return path, without any `callbackUrl`
 * already present (each redirect would otherwise nest the previous one).
 */
export function currentCallbackUrl(): string {
  try {
    const url = new URL(window.location.href)
    url.searchParams.delete('callbackUrl')
    const search = url.searchParams.toString()
    const value = url.pathname + (search ? `?${search}` : '')
    return value.startsWith('/') && !value.startsWith('//') && !value.includes('://') ? value : '/'
  } catch {
    return '/'
  }
}

/**
 * Starts the shared sign-in recovery for an expired portal session and returns
 * the user to the current page afterwards. All callers in a document share one
 * recovery, so calling this after the global 401 handler has already started
 * it is a no-op.
 */
export function recoverPortalSession(): void {
  void forceSignout({ callbackUrl: currentCallbackUrl() }).catch(() => undefined)
}
