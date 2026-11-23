/**
 * Converts a failed browser request — a non-OK `fetch` `Response`, an error
 * thrown by the shared `fetcher` in `apiClient.ts`, or a network failure —
 * into a plain-language, actionable message an admin can act on.
 *
 * Never surfaces machine codes (`reauth_required`), raw upstream bodies,
 * stack traces, or status-only text such as "HTTP 500". A caught 401/403 is
 * never assumed to be a consent gap from status alone: that distinction
 * relies on the server-provided `consentRequired` flag.
 *
 * Not every 401 means "sign in to the portal again": `requiresDeviceAuth`
 * (Power Platform Licensing API device-code) and `requiresDevOpsAuth` (Azure
 * DevOps provider) are separate identities that a portal sign-in cannot
 * refresh, so they map to their own kinds instead of `reauth`. This mirrors
 * `csrf-client.ts`'s global 401 redirect, which exempts the same two flags
 * (plus `consentRequired` and resource `interactionRequired`) for the same reason. Only a 401 with none of
 * those flags — a genuine portal session expiry — maps to `reauth`.
 *
 * `useCollection.ts`'s `describeCollectionError` is a thin backward-compatible
 * alias over `describeClientApiError` here; do not duplicate this mapping.
 */

export type ClientErrorKind =
  | 'reauth'
  | 'deviceAuth'
  | 'devOpsAuth'
  | 'consent'
  | 'interaction'
  | 'forbidden'
  | 'invalid'
  | 'notFound'
  | 'throttled'
  | 'failed'

export interface ClientApiError {
  kind: ClientErrorKind
  message: string
}

interface NormalizedApiError {
  status?: number
  details?: string
  info?: string
  consentRequired?: boolean
  interactionRequired?: boolean
  /** Power Platform Licensing API style device-code sign-in; see `apiClient.ts`. */
  requiresDeviceAuth?: boolean
  /** Azure DevOps provider sign-in, separate from the portal session. */
  requiresDevOpsAuth?: boolean
}

/** Field-level messages from a route's `{ issues: [{ message }] }` 400 body. */
function validationIssues(info: string | undefined): string | undefined {
  if (!info) return undefined
  try {
    const body = JSON.parse(info) as { issues?: Array<{ message?: unknown }> }
    const messages = (body.issues ?? [])
      .map((issue) => issue.message)
      .filter((message): message is string => typeof message === 'string' && message.length > 0)
    return messages.length ? messages.join(' ') : undefined
  } catch {
    return undefined
  }
}

function capitalize(subject: string): string {
  return subject.length ? subject.charAt(0).toUpperCase() + subject.slice(1) : subject
}

/** A route error code such as `reauth_required`, not a sentence an admin can act on. */
const MACHINE_CODE_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/
const RESTATED_STATUS_PATTERN = /^(graph api error|http error|error)\s*:?\s*\d{3}$/i
const CLIENT_ERROR_KINDS: readonly ClientErrorKind[] = [
  'reauth',
  'deviceAuth',
  'devOpsAuth',
  'consent',
  'interaction',
  'forbidden',
  'invalid',
  'notFound',
  'throttled',
  'failed',
]

/**
 * Defensive client-side filter for route fields that might still carry raw
 * upstream/Graph payloads. The long-term fix is for every route to emit only
 * explicitly vetted `clientDetail` text via the shared server error helpers,
 * but this UI helper must not trust ad-hoc `details`/`message` bodies.
 */
function looksLikeUnsafeUpstreamDetail(value: string): boolean {
  const trimmed = value.trim()
  return (
    trimmed.length > 300 ||
    /^[{[]/.test(trimmed) ||
    /(odata\.error|innererror|request-id|client-request-id|activityid)/i.test(trimmed) ||
    RESTATED_STATUS_PATTERN.test(trimmed)
  )
}

function toSafeDetail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (MACHINE_CODE_PATTERN.test(trimmed) || looksLikeUnsafeUpstreamDetail(trimmed)) return undefined
  return trimmed
}

function unreachableMessage(subject: string): string {
  return `${capitalize(subject)} could not be reached. Check your connection and try again.`
}

function isClientApiError(value: unknown): value is ClientApiError {
  if (!value || typeof value !== 'object') return false
  const error = value as Partial<ClientApiError>
  return (
    typeof error.message === 'string' &&
    typeof error.kind === 'string' &&
    CLIENT_ERROR_KINDS.includes(error.kind as ClientErrorKind)
  )
}

function isNetworkFailure(error: unknown): boolean {
  if (
    typeof DOMException !== 'undefined' &&
    error instanceof DOMException &&
    error.name === 'AbortError'
  ) {
    return true
  }
  if (error instanceof TypeError) return true
  if (!(error instanceof Error)) return false
  return error.name === 'AbortError' || /fetch|network/i.test(error.message)
}

/**
 * Maps an already-normalized error — `status`/`details`/`consentRequired`
 * attached, as the shared `fetcher` in `apiClient.ts` does — to a
 * `ClientApiError`. Use `parseApiErrorResponse` for a non-OK raw `fetch()`
 * `Response`, or `describeCaughtClientError` in the surrounding `catch` block
 * for thrown rejections such as network failures.
 */
export function describeClientApiError(error: unknown, subject: string): ClientApiError {
  const err = (error ?? {}) as NormalizedApiError
  // A machine code such as `reauth_required` or `internal_error` is not a
  // message an admin can act on; only a route-provided sentence is ever
  // shown verbatim, regardless of which status carried it.
  const detail = toSafeDetail(err.details)

  // A consent gap is reported explicitly by the server; it is never inferred
  // from a bare 401/403 status.
  if (err.consentRequired) {
    return {
      kind: 'consent',
      message: detail ?? `An administrator must grant consent for ${subject}.`,
    }
  }
  if (err.interactionRequired) {
    return {
      kind: 'interaction',
      message: detail ?? `Complete the required interactive authentication for ${subject} in the signed-in organization, then retry.`,
    }
  }

  // A device-code or Azure DevOps identity is separate from the portal
  // session: signing in to the portal again does not fix either failure, so
  // `csrf-client.ts`'s global sign-in redirect deliberately exempts both
  // flags too (see its `shouldRedirectToSignin`). Only a genuine portal
  // session expiry — no flag set — reaches the `401` case below and maps to
  // `reauth`.
  if (err.requiresDeviceAuth) {
    return {
      kind: 'deviceAuth',
      message: detail ?? `This requires a separate device sign-in that this portal can't start automatically.`,
    }
  }
  if (err.requiresDevOpsAuth) {
    return {
      kind: 'devOpsAuth',
      // Matches the wording already shown on the Azure DevOps project/work-item pages.
      message: detail ?? 'Sign in with the Azure DevOps provider to continue.',
    }
  }

  switch (err.status) {
    case 400:
      return {
        kind: 'invalid',
        message: validationIssues(err.info) ?? detail ?? `The request for ${subject} was not valid.`,
      }
    case 401:
      return {
        kind: 'reauth',
        message: detail ?? 'Your sign-in has expired. Sign in again to continue.',
      }
    case 403:
      return {
        kind: 'forbidden',
        message: detail ?? `You don't have permission for ${subject}. Check your role and the app's permissions.`,
      }
    case 404:
      return {
        kind: 'notFound',
        message: detail ?? `${capitalize(subject)} could not be found. It may have been deleted or moved.`,
      }
    case 429:
      return { kind: 'throttled', message: `Requests for ${subject} are being limited. Wait a minute and try again.` }
    case 0:
      // The shared fetcher tags network failures with status 0; there is no
      // response body to read a detail from.
      return { kind: 'failed', message: unreachableMessage(subject) }
    default:
      return { kind: 'failed', message: detail ?? `Something went wrong with ${subject}. Try again.` }
  }
}

/**
 * Maps a caught raw `fetch()` rejection to the same plain-language
 * `ClientApiError` shape used for non-OK responses. Use this in the outer
 * `catch` block around a raw `fetch()` call; it preserves a previously thrown
 * `ClientApiError`, translates network failures to the same status-0 wording
 * as `describeClientApiError`, and falls back to normalized-error handling for
 * objects shaped like `apiClient.ts`'s shared `fetcher` errors.
 */
export function describeCaughtClientError(error: unknown, subject: string): ClientApiError {
  if (isClientApiError(error)) return error
  if (isNetworkFailure(error)) {
    return { kind: 'failed', message: unreachableMessage(subject) }
  }
  return describeClientApiError(error, subject)
}

/**
 * Safely reads a non-OK raw `fetch()` `Response` body — tolerating an empty or
 * non-JSON body — and converts it to a plain-language `ClientApiError`. Use
 * this immediately after `if (!response.ok)`; use `describeCaughtClientError`
 * in the surrounding `catch` block for thrown `fetch()` rejections.
 */
export async function parseApiErrorResponse(response: Response, subject: string): Promise<ClientApiError> {
  let body: Record<string, unknown> = {}
  try {
    const text = await response.text()
    if (text) {
      const parsed = JSON.parse(text) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>
      }
    }
  } catch {
    body = {}
  }

  const rawError = typeof body.error === 'string' ? body.error : undefined
  const details =
    toSafeDetail(body.details) ||
    toSafeDetail(body.message) ||
    toSafeDetail(rawError) ||
    undefined

  return describeClientApiError(
    {
      status: response.status,
      details: details || undefined,
      consentRequired: body.consentRequired === true,
      interactionRequired: body.interactionRequired === true,
      requiresDeviceAuth: body.requiresDeviceAuth === true,
      requiresDevOpsAuth: body.requiresDevOpsAuth === true,
      info: Array.isArray(body.issues) ? JSON.stringify({ issues: body.issues }) : undefined,
    },
    subject,
  )
}
