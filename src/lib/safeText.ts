/**
 * URL and HTML-to-text helpers that need no HTML sanitizer.
 *
 * These live apart from `sanitize.ts` deliberately. `sanitize.ts` imports
 * `isomorphic-dompurify` at module scope, which ships the sanitizer to the
 * browser and loads jsdom when a route is pre-rendered on the server. Modules
 * that only need `safeHref` or `htmlToText` should import from here so they do
 * not pay for it. Behavior is unchanged; `sanitize.ts` re-exports both.
 */

// URL schemes we permit inside an anchor `href`. React does not block
// `javascript:` / `vbscript:` / `data:` URLs at runtime (only in dev mode via
// a warning), so any dynamic href sourced from an upstream API (RSS feeds,
// Graph, Azure Resource Manager, etc.) must be normalized through this
// allowlist before being rendered (OWASP A03, DOM-based XSS + open redirect).
const SAFE_HREF_SCHEMES = new Set([
  'http:',
  'https:',
  'mailto:',
  'tel:',
])

/**
 * Return `raw` if it parses to a URL with an allowed scheme, otherwise
 * `undefined`. Callers should either omit the anchor entirely or fall back to
 * a placeholder (e.g. `#`) when this returns `undefined`.
 *
 * Relative URLs are accepted and resolved against the current document
 * origin; the resulting absolute URL still has to match the allowlist.
 */
export function safeHref(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = String(raw).trim()
  if (!trimmed) return undefined
  try {
    // Same-origin base so protocol-relative and root-relative URLs resolve.
    const base = typeof window !== 'undefined' ? window.location.origin : 'https://portal.local'
    const url = new URL(trimmed, base)
    return SAFE_HREF_SCHEMES.has(url.protocol) ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/**
 * Convert an untrusted HTML string to plain text without executing scripts,
 * firing image `onerror`, or fetching remote resources.
 *
 * A common (unsafe) pattern is:
 *   const tmp = document.createElement('div')
 *   tmp.innerHTML = html        // fires <img onerror> even when detached
 *   return tmp.textContent
 * `DOMParser` builds an inert document — no resource loads, no event dispatch
 * — which makes it safe for arbitrary attacker-influenced input such as RSS
 * feed titles/descriptions (OWASP A03).
 */
export function htmlToText(html: string): string {
  if (!html) return ''
  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return html.replace(/<[^>]*>/g, '')
  }
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    return (doc.body.textContent || '').trim()
  } catch {
    return html.replace(/<[^>]*>/g, '')
  }
}
