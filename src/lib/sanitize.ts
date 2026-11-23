import DOMPurify from 'isomorphic-dompurify'

/**
 * Sanitizes an HTML string using DOMPurify to prevent XSS attacks.
 * Safe to use with dangerouslySetInnerHTML.
 */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } })
}

const RICH_TEXT_TAGS = [
  'p', 'br', 'strong', 'em', 'u', 'ol', 'ul', 'li', 'a',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'code', 'pre', 'blockquote', 'span', 'div',
]

type SanitizeConfig = Parameters<typeof DOMPurify.sanitize>[1]

// Runs one sanitize pass with a link policy scoped to that call: every link
// that survives opens in a new tab without leaking the opener, and every
// button is forced to type="button". The hook is removed again synchronously
// so other DOMPurify callers keep their own behavior.
function sanitizeWithLinkPolicy(html: string, config: NonNullable<SanitizeConfig>): string {
  const hook = (node: Element) => {
    if (node.tagName === 'A') {
      if (node.getAttribute('href')) {
        node.setAttribute('target', '_blank')
        node.setAttribute('rel', 'noopener noreferrer')
      } else {
        node.removeAttribute('target')
        node.removeAttribute('rel')
      }
    } else if (node.tagName === 'BUTTON') {
      node.setAttribute('type', 'button')
    }
  }
  DOMPurify.addHook('afterSanitizeAttributes', hook)
  try {
    return String(DOMPurify.sanitize(html, config))
  } finally {
    DOMPurify.removeHook('afterSanitizeAttributes', hook)
  }
}

/**
 * Sanitizes ServiceNow knowledge article HTML for display on the portal origin.
 * Images, inline styles, and classes are dropped: a remote image is a tracking
 * beacon that the CSP `img-src https:` allowance would not stop, and styling
 * could imitate portal UI. Structure, links, and tables are kept.
 */
export function sanitizeKnowledgeArticleHtml(html: string): string {
  return sanitizeWithLinkPolicy(html, {
    ALLOWED_TAGS: [...RICH_TEXT_TAGS, 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
    ALLOWED_ATTR: ['href', 'title'],
    ALLOW_DATA_ATTR: false,
  })
}

/**
 * Sanitizes model- or app-generated chat bubble HTML. Presentation comes from
 * the container's CSS, so `style` and `class` are not allowed. The only
 * interactive element is the knowledge-article button identified by the
 * `data-article-id` and `data-kb-article` attributes.
 */
export function sanitizeAssistantChatHtml(html: string): string {
  return sanitizeWithLinkPolicy(html, {
    ALLOWED_TAGS: [...RICH_TEXT_TAGS, 'button'],
    ALLOWED_ATTR: ['href', 'data-article-id', 'data-kb-article', 'data-kb-card'],
    ALLOW_DATA_ATTR: false,
  })
}

// Re-exported so existing `@/lib/sanitize` callers keep working. Modules that need
// only these DOM-free helpers should import from `@/lib/safeText` directly to avoid
// loading the HTML sanitizer.
export { safeHref, htmlToText } from './safeText'

// Prototype-pollution guard for JSON payloads that originate outside the
// running process now lives in `safeJson.ts`, which has no DOMPurify import.
// Re-exported here so existing `@/lib/sanitize` callers keep working. Modules
// that need only JSON parsing should import from `@/lib/safeJson` directly to
// avoid pulling the HTML sanitizer into their bundle.
export { safeJsonParse } from './safeJson'

