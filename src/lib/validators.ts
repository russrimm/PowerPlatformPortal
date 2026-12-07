/**
 * Centralized validation/escape helpers for security-sensitive boundaries.
 *
 * Use these instead of ad-hoc regex / string concatenation when:
 *   - Building OData $filter / $select / $search / $orderby strings
 *   - Accepting Azure resource IDs from caller input
 *   - Validating Dataverse / Power Platform `instanceUrl`
 *   - Performing server-side fetch() of user-supplied URLs (SSRF guard)
 *
 * Every helper is server-safe and dependency-free.
 */

import { z } from 'zod'

// ────────────────────────────────────────────────────────────────────────────
// OData
// ────────────────────────────────────────────────────────────────────────────

/**
 * Escape a value for safe use inside an OData $filter single-quoted string.
 * Per OData v4 §5.1.7: literal single quotes are doubled. Reject characters that
 * can break out of the URL boundary (newlines, NUL).
 */
export function escapeODataLiteral(value: string): string {
  if (typeof value !== 'string') throw new Error('escapeODataLiteral: value must be a string')
  if (/[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('escapeODataLiteral: control characters not allowed')
  }
  return value.replace(/'/g, "''")
}

/**
 * Validate an OData $select clause to a conservative shape: comma-separated
 * identifiers. Rejects parentheses, expansion syntax, or anything that could
 * smuggle additional query parameters.
 */
export const ODATA_SELECT_RE = /^[A-Za-z0-9_,]+$/

/** OData $orderby: identifier(s) optionally followed by `asc`/`desc`. */
export const ODATA_ORDERBY_RE = /^[A-Za-z0-9_]+(\s+(asc|desc))?(,\s*[A-Za-z0-9_]+(\s+(asc|desc))?)*$/

// ────────────────────────────────────────────────────────────────────────────
// GUID / Azure shapes
// ────────────────────────────────────────────────────────────────────────────

export const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
export const SUBSCRIPTION_ID_RE = GUID_RE

/** Azure resource group name. https://learn.microsoft.com/azure/azure-resource-manager/management/resource-name-rules */
export const RESOURCE_GROUP_RE = /^[A-Za-z0-9._()\-]{1,90}$/

/** ARM API version: 2024-04-01 or 2024-04-01-preview. */
export const ARM_API_VERSION_RE = /^\d{4}-\d{2}-\d{2}(-preview)?$/

/**
 * SharePoint site ID format: `tenant.sharepoint.com,SITE_GUID,WEB_GUID` (one or two GUIDs).
 * Used by Graph `/sites/{siteId}` endpoints.
 */
export const SHAREPOINT_SITE_ID_RE =
  /^[a-z0-9.-]+\.sharepoint\.[a-z.]+,[0-9a-fA-F-]{36}(,[0-9a-fA-F-]{36})?$/i

/** ServiceNow sys_id: 32-char lowercase hex (no dashes). */
export const SERVICENOW_SYS_ID_RE = /^[a-f0-9]{32}$/i

/** Dataverse "logical name" / Power Platform unique-name: lowercase letters / digits / underscore. */
export const LOGICAL_NAME_RE = /^[a-z][a-z0-9_]{0,127}$/

/**
 * Generic "safe slug" — alphanumeric, dash, underscore, dot. Useful for `[name]`-style route params.
 *
 * SECURITY: `.` and `..` are rejected outright. Dots are otherwise allowed, so
 * the character class alone would accept a bare `..`. That is inert today only
 * because every path separator is rejected and a lone `..` cannot traverse on
 * its own — but a caller that joins a slug into a path should not have to know
 * that. Excluding the two traversal segments removes the dependency.
 */
export const SAFE_SLUG_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/

/**
 * Intune managed app (MAM) policy ID. Graph returns type-prefixed IDs for app
 * protection policies — `T_<guid>` for iOS and `A_<guid>` for Android — so a
 * bare GUID check rejects most real policies. Dots and slashes stay excluded so
 * the value can't smuggle extra path segments.
 */
export const MANAGED_APP_POLICY_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

/** Azure resource SKU/license ID. Most are GUIDs but some are short alphanumeric. */
export const SKU_ID_RE = /^[A-Za-z0-9-]{1,64}$/

/**
 * Validate an ARM resource ID against the canonical Azure shape.
 *   /subscriptions/{guid}[/resourceGroups/{name}][/providers/{ns}/{type}/{name}[/{type}/{name}]…]
 * Allows management-group scope too.
 */
const ARM_RESOURCE_ID_RE =
  /^\/(subscriptions\/[0-9a-fA-F-]{36}|providers\/Microsoft\.Management\/managementGroups\/[A-Za-z0-9._\-()]{1,90}|tenants\/[0-9a-fA-F-]{36})(\/resourceGroups\/[A-Za-z0-9._()\-]{1,90})?(\/providers\/[A-Za-z0-9._\-]+(\/[A-Za-z0-9._()\-\/]+)?)?$/

export function isValidArmResourceId(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false
  // Disallow query strings, URL fragments, and path traversal sequences.
  if (value.includes('?') || value.includes('#') || value.includes('..')) return false
  return ARM_RESOURCE_ID_RE.test(value)
}

/**
 * True when a value contains an ASCII control character (U+0000-U+001F or
 * U+007F), which no URL path segment or OData literal can carry safely.
 */
export function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * Path-safety check for an ARM scope or resource ID that is placed in a
 * management.azure.com URL path. Unlike {@link isValidArmResourceId} it does
 * not validate segment names or casing, because ARM and Policy Insights return
 * lower-cased IDs (`/resourcegroups/`) that the strict pattern rejects. It
 * only requires a subscription or management-group root and rejects anything
 * that could leave the path: query or fragment markers, traversal, encoded
 * characters, backslashes and control characters.
 */
const ARM_PATH_RE =
  /^\/(subscriptions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|providers\/microsoft\.management\/managementgroups\/[^/]+)(\/[^/]+)*$/i

export function isArmPath(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false
  if (/[?#%\\]/.test(value) || hasControlCharacters(value)) return false
  if (value.split('/').some((segment) => segment === '.' || segment === '..')) return false
  return ARM_PATH_RE.test(value)
}

// ────────────────────────────────────────────────────────────────────────────
// Dataverse / Power Platform
// ────────────────────────────────────────────────────────────────────────────

/**
 * Accept only canonical Dataverse environment hostnames:
 *   https://<org>.crm[<N>].dynamics.com
 *   https://<org>.api.crm[<N>].dynamics.com
 * Excludes attacker-controlled hosts whose substring matches `.crm.dynamics.com`.
 */
const DATAVERSE_URL_RE =
  /^https:\/\/[a-z0-9-]+\.(?:api\.)?crm[0-9]{0,3}\.dynamics\.com\/?$/i

export function isValidDataverseUrl(value: string): boolean {
  if (typeof value !== 'string') return false
  return DATAVERSE_URL_RE.test(value.trim())
}

export function normalizeDataverseUrl(value: string): string | null {
  if (!isValidDataverseUrl(value)) return null
  return value.trim().replace(/\/$/, '')
}

/**
 * Standard 400 response for an invalid/missing Dataverse instanceUrl.
 * Use as: `const denied = denyIfInvalidDataverseUrl(instanceUrl); if (denied) return denied;`
 * Imported separately because validators.ts must stay free of Next.js dependencies
 * for tests; see `assertDataverseUrlOr400` in api-auth.ts for the NextResponse helper.
 */
export const DATAVERSE_URL_ERROR = 'Invalid instanceUrl. Expected https://<org>.crm[N].dynamics.com'

/**
 * Zod schema for a Dataverse `instanceUrl` body/query parameter.
 * Use in route Zod schemas like:
 *   const Schema = z.object({ instanceUrl: dataverseUrlSchema, ... })
 */
export const dataverseUrlSchema = z
  .string()
  .refine((v) => isValidDataverseUrl(v), { message: DATAVERSE_URL_ERROR })

/**
 * True when `candidate` is an absolute HTTPS URL addressing exactly the
 * collection at `expectedCollectionUrl` — same origin (scheme, host and port),
 * same path, and no embedded credentials or fragment.
 *
 * Use this before following a continuation URL that was round-tripped through
 * the browser, such as an OData `@odata.nextLink`. The query string is
 * deliberately ignored, because that is where the opaque continuation token
 * lives; the origin and path are what must not move. Without this check, a
 * caller could hand the server an arbitrary URL to fetch with its own
 * credentials attached. Pair it with `redirect: 'error'` on the fetch so the
 * credential cannot follow a redirect off the collection.
 */
export function isSameCollectionUrl(expectedCollectionUrl: string, candidate: string): boolean {
  if (typeof candidate !== 'string') return false
  try {
    const expected = new URL(expectedCollectionUrl)
    const actual = new URL(candidate)
    return (
      actual.protocol === 'https:' &&
      actual.origin === expected.origin &&
      actual.pathname === expected.pathname &&
      !actual.username &&
      !actual.password &&
      !actual.hash
    )
  } catch {
    return false
  }
}

// ────────────────────────────────────────────────────────────────────────────
// CVE
// ────────────────────────────────────────────────────────────────────────────

export const CVE_ID_RE = /^CVE-\d{4}-\d{4,7}$/i

// ────────────────────────────────────────────────────────────────────────────
// SSRF guard for server-side fetch() of user-supplied URLs
// ────────────────────────────────────────────────────────────────────────────

const SSRF_BLOCKED_IPV4 = [
  // RFC 1918 / link-local / loopback / IMDS
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./, // includes 169.254.169.254 Azure IMDS
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./, // CGNAT
  /^198\.1[89]\./, // RFC 2544 benchmark
  /^224\./, // multicast
  /^255\.255\.255\.255$/,
]

function looksLikePrivateIPv4(host: string): boolean {
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) return false
  return SSRF_BLOCKED_IPV4.some((re) => re.test(host))
}

/**
 * Extract the embedded IPv4 address from an IPv4-mapped IPv6 host.
 *
 * SECURITY: WHATWG `new URL()` canonicalises the dotted form to hex, so
 * `https://[::ffff:169.254.169.254]/` arrives here as `[::ffff:a9fe:a9fe]`.
 * Matching on `::ffff:169.254.` therefore never fires on a host that came from
 * a parsed URL, which previously left IMDS reachable through the mapped form.
 * Both spellings are decoded so the full IPv4 blocklist applies to either.
 */
function extractMappedIPv4(lower: string): string | null {
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(lower)
  if (dotted) return dotted[1]

  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
  if (hex) {
    const high = Number.parseInt(hex[1], 16)
    const low = Number.parseInt(hex[2], 16)
    return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`
  }

  return null
}

function looksLikePrivateIPv6(host: string): boolean {
  if (!host.includes(':')) return false
  const lower = host.toLowerCase().replace(/^\[/, '').replace(/\]$/, '')

  // IPv4-mapped addresses are decoded and run through the IPv4 blocklist, so
  // every blocked IPv4 range is covered rather than the four that were spelled
  // out here before.
  const mapped = extractMappedIPv4(lower)
  if (mapped) return looksLikePrivateIPv4(mapped)

  // loopback, link-local, ULA
  return (
    lower === '::1' ||
    lower.startsWith('fe80:') ||
    lower.startsWith('fc') ||
    lower.startsWith('fd')
  )
}

export interface SsrfAssertOptions {
  /** Allowed hostname suffixes (e.g. ['.microsoft.com', 'microsoft.com']). */
  allowedHostSuffixes: string[]
  /** Allowed protocols (default ['https:']). */
  allowedProtocols?: string[]
}

/**
 * Validate that an outbound URL is safe to fetch server-side. Returns the parsed URL on
 * success or throws on rejection. Callers should catch and return 400/403 to the user.
 *
 * Notes:
 *   - We do not resolve DNS here. Production deployments behind an egress proxy / VNet
 *     should pair this with network-level egress restrictions. For App Service alone,
 *     blocking literal IMDS / RFC1918 literals + an allowlist is the practical control.
 */
export function assertExternalUrl(rawUrl: string, options: SsrfAssertOptions): URL {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
    throw new Error('Invalid URL')
  }
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('Invalid URL')
  }

  const allowedProtocols = options.allowedProtocols ?? ['https:']
  if (!allowedProtocols.includes(url.protocol)) {
    throw new Error(`Protocol ${url.protocol} is not allowed`)
  }

  // Reject credentials in URL (https://user:pass@host/).
  if (url.username || url.password) {
    throw new Error('Credentials in URL are not allowed')
  }

  const hostname = url.hostname.toLowerCase()
  if (!hostname) throw new Error('Missing hostname')

  if (looksLikePrivateIPv4(hostname) || looksLikePrivateIPv6(hostname)) {
    throw new Error('Private / loopback addresses are not allowed')
  }

  const matchesAllowlist = options.allowedHostSuffixes.some((suffix) => {
    const s = suffix.toLowerCase()
    if (s.startsWith('.')) return hostname.endsWith(s) || hostname === s.slice(1)
    return hostname === s
  })

  if (!matchesAllowlist) {
    throw new Error(`Host ${hostname} is not in the allowlist`)
  }

  return url
}

// Exposed only so unit tests can exercise the dotted-form branch of
// `extractMappedIPv4` directly. WHATWG `new URL()` always canonicalises an
// IPv4-mapped IPv6 literal to hex before this module ever sees it (see the
// comment on the function), so that branch is unreachable through the public
// `assertExternalUrl` entry point — it exists as defense-in-depth for any
// future caller that hands `extractMappedIPv4` a raw, non-canonicalised host.
export const __testing = { extractMappedIPv4 }
