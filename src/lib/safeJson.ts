/**
 * JSON hardening helpers.
 *
 * These live apart from `sanitize.ts` deliberately. `sanitize.ts` imports
 * `isomorphic-dompurify` at module scope, so anything importing from it pulls
 * ~10 KB gzip of HTML sanitizer into its bundle. The navigation preferences hook
 * runs in the shared app layout and needs only `safeJsonParse`, which put
 * DOMPurify into the JS chunk loaded by every single route.
 *
 * No sanitization behavior changes with this split: HTML sanitizing still
 * imports DOMPurify synchronously in `sanitize.ts`.
 */

// Prototype-pollution guard for JSON payloads that originate outside the
// running process (localStorage, sessionStorage, URL fragments, imported
// files). `JSON.parse` sets `__proto__` as an own enumerable property, but
// downstream code that spreads/merges the result can promote it onto
// Object.prototype — deleting these keys defense-in-depth blocks that path.
function stripDangerousKeys(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    for (const item of value) stripDangerousKeys(item)
    return value
  }
  const record = value as Record<string, unknown>
  delete record['__proto__']
  delete record['constructor']
  delete record['prototype']
  for (const k of Object.keys(record)) stripDangerousKeys(record[k])
  return record
}

/**
 * Safely parse a JSON string that came from an untrusted store (localStorage,
 * sessionStorage, imported file, URL fragment). Returns `undefined` when the
 * input is missing/invalid; `validator` narrows the shape and doubles as the
 * final gate.
 *
 * Applies a `__proto__`/`constructor`/`prototype` scrub before validation to
 * mitigate prototype-pollution downstream (OWASP A03 client-side).
 */
export function safeJsonParse<T>(
  raw: string | null | undefined,
  validator: (value: unknown) => value is T,
): T | undefined {
  if (raw == null || raw === '') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  const cleaned = stripDangerousKeys(parsed)
  return validator(cleaned) ? cleaned : undefined
}
