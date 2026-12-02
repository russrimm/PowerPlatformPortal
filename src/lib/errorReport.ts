/**
 * Builds prefilled GitHub issue reports from client-side errors.
 *
 * Runs in the browser, so it never touches tokens or server state. The report is
 * handed to GitHub as a prefilled `issues/new` URL: the user reviews the content
 * and posts it under their own account. Nothing is transmitted by the portal.
 *
 * Everything placed in a report passes through `redactSensitive` first, because
 * error messages and stacks in this app routinely carry UPNs, tenant/object
 * GUIDs, and occasionally bearer tokens from failed upstream calls.
 */

import { PORTAL_REPO } from '@/lib/portalRepo'

export const DEFAULT_ISSUES_REPO = PORTAL_REPO

/** Keeps the final URL clear of browser and GitHub query-length limits. */
const MAX_URL_LENGTH = 7000

/** Stack traces are long and repetitive; the top frames carry the signal. */
const MAX_STACK_LINES = 20

const REDACTION_RULES: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // JSON web tokens — must run before the generic long-string rule.
  { pattern: /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+/g, replacement: '[redacted-jwt]' },
  // Authorization header values.
  { pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, replacement: '$1 [redacted-token]' },
  // Secret-bearing query string and JSON values.
  {
    pattern:
      /(["']?(?:access_token|id_token|refresh_token|client_secret|password|pwd|secret|api[_-]?key|sig|sas|code)["']?\s*[:=]\s*["']?)([^&"'\s,}]{4,})/gi,
    replacement: '$1[redacted]',
  },
  // Email addresses and user principal names.
  { pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, replacement: '[redacted-upn]' },
  // Tenant, object, subscription, and correlation GUIDs.
  {
    pattern: /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g,
    replacement: '[redacted-guid]',
  },
  { pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, replacement: '[redacted-ip]' },
  // Any remaining long opaque string is treated as a credential.
  { pattern: /\b[A-Za-z0-9_-]{40,}\b/g, replacement: '[redacted-secret]' },
]

/**
 * Strips identifiers and credentials from arbitrary text.
 *
 * Deliberately biased toward over-redaction: losing a stack frame is preferable
 * to publishing a tenant identifier or token into an issue tracker.
 */
export function redactSensitive(input: string | undefined | null): string {
  if (!input) return ''
  return REDACTION_RULES.reduce(
    (text, { pattern, replacement }) => text.replace(pattern, replacement),
    input,
  )
}

export interface ErrorReportContext {
  error: Error & { digest?: string }
  /** Where the failure surfaced, e.g. `NextErrorPage` or a page name. */
  boundary?: string
  /** Free-text description supplied by the user. */
  userNotes?: string
}

/** Resolves the target repo, allowing deployments to redirect reports. */
export function getIssuesRepo(): string {
  const configured = process.env.NEXT_PUBLIC_GITHUB_ISSUES_REPO?.trim()
  return configured && configured.includes('/') ? configured : DEFAULT_ISSUES_REPO
}

export function buildIssueTitle({ error, boundary }: ErrorReportContext): string {
  const message = redactSensitive(error?.message) || 'Unknown error'
  const scope = boundary ? `${boundary}: ` : ''
  const title = `[Portal 360°] ${scope}${message}`
  return title.length > 120 ? `${title.slice(0, 117)}...` : title
}

function truncateStack(stack: string | undefined): string {
  if (!stack) return 'No stack trace available.'
  const lines = stack.split('\n')
  const kept = lines.slice(0, MAX_STACK_LINES).join('\n')
  return lines.length > MAX_STACK_LINES
    ? `${kept}\n  ... ${lines.length - MAX_STACK_LINES} more frame(s) omitted`
    : kept
}

export function buildIssueBody({ error, boundary, userNotes }: ErrorReportContext): string {
  const href = typeof window !== 'undefined' ? window.location.href : 'unknown'
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'

  return [
    '### What happened',
    '',
    userNotes?.trim() ? redactSensitive(userNotes.trim()) : '_No additional detail provided._',
    '',
    '### Error',
    '',
    '```',
    redactSensitive(error?.message) || 'Unknown error',
    '```',
    '',
    '### Where',
    '',
    `- Page: \`${redactSensitive(href)}\``,
    `- Boundary: \`${boundary ?? 'unknown'}\``,
    error?.digest ? `- Digest: \`${redactSensitive(error.digest)}\`` : '',
    `- Occurred: ${new Date().toISOString()}`,
    '',
    '### Stack trace',
    '',
    '```',
    redactSensitive(truncateStack(error?.stack)),
    '```',
    '',
    '### Environment',
    '',
    `- User agent: \`${userAgent}\``,
    '',
    '---',
    '',
    '_Filed from Portal 360°. Identifiers (UPNs, GUIDs, IPs) and credentials are',
    'redacted automatically before this report is generated._',
  ]
    .filter((line) => line !== '')
    .join('\n')
    // Collapse the runs of blank lines that filtering above can leave behind.
    .replace(/\n{3,}/g, '\n\n')
}

export interface IssueReport {
  title: string
  body: string
  url: string
  /** True when the body had to be shortened to fit the URL. */
  truncated: boolean
}

/**
 * Produces the prefilled `issues/new` URL plus the exact content it encodes.
 *
 * The body is trimmed if the assembled URL would exceed `MAX_URL_LENGTH`; the
 * caller should offer a clipboard copy so nothing is silently lost.
 */
export function buildIssueReport(context: ErrorReportContext): IssueReport {
  const repo = getIssuesRepo()
  const title = buildIssueTitle(context)
  const fullBody = buildIssueBody(context)

  const toUrl = (body: string) => {
    const params = new URLSearchParams({ title, body, labels: 'bug' })
    return `https://github.com/${repo}/issues/new?${params.toString()}`
  }

  let body = fullBody
  let url = toUrl(body)
  let truncated = false

  if (url.length > MAX_URL_LENGTH) {
    truncated = true
    const notice = '\n\n_Report truncated to fit the URL. Use "Copy details" for the full text._'
    // Shrink until the encoded URL fits; encoding expands length unpredictably.
    let limit = body.length
    while (limit > 200 && toUrl(body.slice(0, limit) + notice).length > MAX_URL_LENGTH) {
      limit -= 200
    }
    body = body.slice(0, limit) + notice
    url = toUrl(body)
  }

  return { title, body, url, truncated }
}
