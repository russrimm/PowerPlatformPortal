/**
 * Allowlist validation for a continuation link (`@odata.nextLink`, `nextLink`,
 * `NextPageLink`) that is about to be fetched with a bearer token.
 *
 * A continuation link is untrusted whenever it crossed a trust boundary: it
 * round-trips through the browser, or it came from an upstream response. If the
 * server follows it blindly, the caller's delegated token is sent to whatever
 * host the link names. Every bearer-forwarding walk must therefore pass the link
 * through this module first. It has no framework imports so route unit tests can
 * exercise it directly.
 */

const MAX_CONTINUATION_LINK_LENGTH = 8192

export interface ContinuationLinkScope {
  /** Origin the token may reach, e.g. `https://org.crm.dynamics.com`. */
  allowedOrigin: string
  /** Required path prefix, e.g. `/api/data/`. */
  pathPrefix?: string
  /** Exact collection path (case-insensitive), e.g. `/api/data/v9.2/EntityDefinitions`. */
  exactPath?: string
}

/**
 * Resolve a continuation link against the URL it came from and return it only
 * when it is HTTPS, on the allowed origin, free of credentials and a fragment,
 * and inside the path scope. Returns `null` for anything else.
 */
export function resolveSameOriginNextLink(
  nextLink: unknown,
  previousUrl: string,
  scope: ContinuationLinkScope,
): string | null {
  if (typeof nextLink !== 'string' || !nextLink || nextLink.length > MAX_CONTINUATION_LINK_LENGTH) return null
  let allowed: URL
  let next: URL
  try {
    allowed = new URL(scope.allowedOrigin)
    next = new URL(nextLink, previousUrl)
  } catch {
    return null
  }
  if (
    next.protocol !== 'https:' ||
    next.origin !== allowed.origin ||
    next.username ||
    next.password ||
    next.hash ||
    // An encoded separator can smuggle a different path past a prefix check.
    /%2f|%5c|\\/i.test(next.pathname) ||
    (scope.pathPrefix && !next.pathname.startsWith(scope.pathPrefix)) ||
    (scope.exactPath && next.pathname.toLowerCase() !== scope.exactPath.toLowerCase())
  ) {
    return null
  }
  return next.toString()
}

export const DATAVERSE_API_PATH_PREFIX = '/api/data/'

/**
 * Validate a Dataverse continuation link for the environment being queried.
 * Pass `exactPath` to pin the link to one collection. Returns the absolute URL
 * to fetch, or `null` when the link must be rejected.
 */
export function resolveDataverseNextLink(
  instanceUrl: string,
  nextLink: unknown,
  options: { exactPath?: string } = {},
): string | null {
  let origin: string
  try {
    origin = new URL(instanceUrl).origin
  } catch {
    return null
  }
  return resolveSameOriginNextLink(nextLink, `${origin}/`, {
    allowedOrigin: origin,
    pathPrefix: DATAVERSE_API_PATH_PREFIX,
    exactPath: options.exactPath,
  })
}

/** Fixed, caller-safe body for a rejected continuation link. */
export const INVALID_CONTINUATION_LINK_ERROR = 'Invalid nextLink. It must continue a previous response for this environment.'
