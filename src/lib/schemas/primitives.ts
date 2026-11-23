import { z } from 'zod'

export const GuidSchema = z
  .string()
  .trim()
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
    'Expected a GUID'
  )

export const RelativeODataIdSchema = z
  .string()
  .min(1)
  .max(2048)
  .trim()
  .refine((value) => !/^https?:\/\//i.test(value), 'Expected a relative @odata.id (not an absolute URL)')
  .refine((value) => !value.startsWith('//'), 'Expected a relative @odata.id')

/**
 * A GUID that upstream APIs hand back wrapped in braces — Dataverse and the
 * Power Automate API both do this. Normalized to a bare lowercase GUID so the
 * caller never has to care which form arrived.
 *
 * Braces must be balanced: `{guid}` and `guid` are accepted, `{guid` and
 * `guid}` are rejected. Stripping braces positionally rather than with a
 * global replace is deliberate — a global strip would silently normalize
 * malformed input into a valid ID, which
 * `tests/security-boundaries.spec.ts` pins against.
 */
export const BracedGuidSchema = z
  .string()
  .trim()
  .transform((value) =>
    value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value,
  )
  .pipe(GuidSchema)
  .transform((value) => value.toLowerCase())

/**
 * An opaque identifier destined for a URL path segment.
 *
 * Mirrors `SAFE_SLUG_RE` in `@/lib/validators`, which is the established guard
 * for `[id]`-style route params. Deliberately permissive — it accepts every real
 * identifier shape these APIs use (bare GUID, `Default-<guid>`, ServiceNow
 * sys_id, Intune `T_<guid>`) — while excluding the separators (`/`, `\`, `?`,
 * `#`, `%`), dot-only traversal segments, and whitespace that let a value
 * escape its path segment.
 */
export const PathSegmentIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._-]+$/, 'Expected an identifier of letters, digits, dot, underscore or dash')
  .refine((value) => value !== '.' && value !== '..', 'Expected a safe path segment identifier')

export function createNonEmptyRecordSchema(expectedMessage: string) {
  return z
    .record(z.string(), z.any())
    .refine((obj) => Object.keys(obj).length > 0, expectedMessage)
}
