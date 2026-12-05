/**
 * Secret detection and redaction shared by the analyzer, the exports and the
 * optional AI step.
 *
 * Every pattern here is anchored or has a bounded quantifier, and inputs are
 * capped, so adversarial text cannot cause catastrophic backtracking.
 */

const MAX_SCAN_CHARS = 200_000

export const SECRET_NAME_PATTERN =
  /secret|password|passwd|pwd|apikey|api_key|api-key|token|credential|connectionstring|privatekey|accesskey|sharedaccess/i

const GUID_ANCHORED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GUID_GLOBAL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const EMAIL_ANCHORED = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,5}$/
const EMAIL_GLOBAL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,5}/g
const URL_ANCHORED = /^https?:\/\/[^\s"'<>]{1,2000}$/i
const URL_GLOBAL = /https?:\/\/[^\s"'<>)\]]{1,2000}/gi
const JWT_GLOBAL = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{0,}/g
const BEARER_GLOBAL = /Bearer\s{1,4}[A-Za-z0-9._~+/=-]{16,}/gi
const CONNECTION_STRING_PART = /(?:AccountKey|SharedAccessKey|Password|Pwd|Secret)\s{0,3}=\s{0,3}[^;\s"']{4,}/gi
const NAMED_ASSIGNMENT = /(?:password|passwd|pwd|secret|apikey|api[_-]?key|token|sas)\s{0,3}[:=]\s{0,3}[^\s,;"'<>]{6,}/gi
const LONG_TOKEN = /[A-Za-z0-9+/_=~.-]{32,}/g
const TOKEN_PREFIXES = /^(?:sk-|ghp_|gho_|github_pat_|xox[abprs]-|AKIA|AIza)/

function entropy(value: string): number {
  const counts = new Map<string, number>()
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let result = 0
  for (const count of counts.values()) {
    const p = count / value.length
    result -= p * Math.log2(p)
  }
  return result
}

function characterClasses(value: string): number {
  return (
    Number(/[a-z]/.test(value)) + Number(/[A-Z]/.test(value)) + Number(/[0-9]/.test(value)) +
    Number(/[^A-Za-z0-9]/.test(value))
  )
}

export function isGuid(value: string): boolean {
  return GUID_ANCHORED.test(value.trim())
}

/**
 * True when a string literal looks like a credential: a JWT or bearer value, a
 * known provider prefix, or a long high-entropy token. A secret-looking
 * neighbor name (`apiKey`, `password`) lowers the bar for shorter values.
 */
export function isSecretLiteral(value: string, nameHint?: string): boolean {
  const text = value.trim()
  if (text.length < 12 || text.length > 4096) return false
  if (/\s/.test(text) || isGuid(text) || URL_ANCHORED.test(text) || EMAIL_ANCHORED.test(text)) return false
  if (/^eyJ[A-Za-z0-9_-]{8,}\./.test(text)) return true
  if (TOKEN_PREFIXES.test(text)) return true
  const named = nameHint ? SECRET_NAME_PATTERN.test(nameHint) : false
  if (named) return text.length >= 12 && characterClasses(text) >= 2 && entropy(text) >= 3
  return text.length >= 32 && /^[A-Za-z0-9+/_=~.-]+$/.test(text) && characterClasses(text) >= 3 && entropy(text) >= 4
}

export type LiteralKind = 'insecure-url' | 'url' | 'guid' | 'email'

/** Classifies a literal that pins an app or flow to one environment, site or person. */
export function classifyEnvironmentLiteral(value: string): LiteralKind | null {
  const text = value.trim()
  if (text.length === 0 || text.length > 2048) return null
  if (GUID_ANCHORED.test(text)) return 'guid'
  if (EMAIL_ANCHORED.test(text)) return 'email'
  if (URL_ANCHORED.test(text)) {
    if (/^http:\/\/(?:localhost|127\.0\.0\.1|schemas\.|www\.w3\.org|json-schema\.org)/i.test(text)) return null
    if (/^https:\/\/(?:schema\.management\.azure\.com|json-schema\.org|learn\.microsoft\.com|docs\.microsoft\.com|aka\.ms)\b/i.test(text)) return null
    return /^http:\/\//i.test(text) ? 'insecure-url' : 'url'
  }
  return null
}

export const LITERAL_LABELS: Record<LiteralKind, string> = {
  'insecure-url': 'cleartext URL',
  url: 'URL',
  guid: 'GUID',
  email: 'email address',
}

/**
 * Replaces emails, URLs, GUIDs, tokens and secret-like runs with markers. Used
 * for text that leaves the analyzer (AI payloads and exports of free text).
 */
export function redactText(input: string): string {
  let text = input.length > MAX_SCAN_CHARS ? input.slice(0, MAX_SCAN_CHARS) : input
  text = text
    .replace(JWT_GLOBAL, '[secret]')
    .replace(BEARER_GLOBAL, '[secret]')
    .replace(CONNECTION_STRING_PART, '[secret]')
    .replace(NAMED_ASSIGNMENT, '[secret]')
    .replace(URL_GLOBAL, '[url]')
    .replace(EMAIL_GLOBAL, '[email]')
    .replace(GUID_GLOBAL, '[id]')
  return text.replace(LONG_TOKEN, (candidate) => (isSecretLiteral(candidate) ? '[secret]' : candidate))
}

/** Marker used wherever a value must not be shown. Carries no part of the value. */
export const SECRET_MARKER = '[secret value not shown]'
