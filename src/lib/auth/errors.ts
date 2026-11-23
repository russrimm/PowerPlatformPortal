/**
 * Typed errors for the delegated-auth (OBO) flow.
 *
 * These are part of the standardization on OBO / delegated tokens for
 * user-triggered Graph / ARM / Exchange / Power Platform calls. See
 * `docs/DELEGATED-AUTH-MIGRATION.md` for context.
 *
 * Route handlers that catch a `DelegatedAuthRequiredError` should respond with
 * HTTP 401 and a JSON body the client recognizes, e.g. `{ error:
 * 'reauth_required', reason: '...' }`, so the UI can prompt the user to sign
 * in again or perform incremental consent — never silently fall back to an
 * app-only token.
 */

/** Reason codes communicated to the UI for delegated-auth failures. */
export type DelegatedAuthReason =
  | 'no_session'
  | 'no_user_token'
  | 'token_expired'
  | 'consent_required'
  | 'invalid_grant'
  | 'obo_failed'

export class DelegatedAuthRequiredError extends Error {
  readonly status = 401
  readonly code = 'reauth_required'
  readonly reason: DelegatedAuthReason
  /** Optional list of scopes that the UI should request via incremental consent. */
  readonly requiredScopes?: string[]
  /**
   * Short, client-safe explanation surfaced to the browser as `details`.
   *
   * `message` is for operators and may carry raw AADSTS text (trace IDs,
   * correlation IDs, tenant hints), so it is never sent to the client. Anything
   * assigned here MUST be safe to render in the UI.
   */
  readonly clientDetail?: string
  /**
   * Marks an Entra configuration gap (AADSTS65001) rather than an expired
   * session. Routes and `apiClient` branch on this to show an actionable
   * "admin consent required" state instead of forcing a sign-out.
   */
  readonly consentRequired?: boolean

  constructor(
    reason: DelegatedAuthReason,
    message?: string,
    requiredScopes?: string[],
    clientDetail?: string,
  ) {
    super(message ?? `Delegated authentication required (${reason}).`)
    this.name = 'DelegatedAuthRequiredError'
    this.reason = reason
    if (requiredScopes && requiredScopes.length > 0) {
      this.requiredScopes = requiredScopes
    }
    if (clientDetail) {
      this.clientDetail = clientDetail
    }
    if (reason === 'consent_required') {
      this.consentRequired = true
    }
  }
}

/** Type-guard for catch blocks. */
export function isDelegatedAuthRequiredError(err: unknown): err is DelegatedAuthRequiredError {
  return err instanceof DelegatedAuthRequiredError
}

/**
 * Thrown when client-credentials (app-only) is invoked from outside a
 * sanctioned background-job entry-point. Used by `src/lib/auth/appOnly.ts`.
 */
export class AppOnlyAuthError extends Error {
  readonly status = 500
  readonly code = 'app_only_misuse'

  constructor(message: string) {
    super(message)
    this.name = 'AppOnlyAuthError'
  }
}
