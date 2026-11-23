/**
 * Converts provider enum values (camelCase, PascalCase, snake_case, or
 * kebab-case) into sentence-case labels suitable for administrators.
 *
 * Pass `overrides` for values whose meaning is not obvious from the words
 * alone, such as `{ confirmedCompromised: 'Confirmed compromised' }`.
 * Empty or missing values return `fallback` so callers never render a blank cell.
 */
export function formatEnumLabel(
  value: string | null | undefined,
  overrides?: Readonly<Record<string, string>>,
  fallback = 'Unknown',
): string {
  if (value === null || value === undefined) return fallback
  const raw = String(value).trim()
  if (!raw) return fallback
  const override = overrides?.[raw]
  if (override) return override

  const words = raw
    .replace(/[_-]+/g, ' ')
    // Split lower→upper and acronym→word boundaries: "userMFARegistered" → "user MFA Registered"
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean)

  return words
    .map((word, index) => {
      // Preserve acronyms such as MFA, SKU, or ID.
      if (word.length > 1 && word === word.toUpperCase()) return word
      const lower = word.toLowerCase()
      return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower
    })
    .join(' ')
}
