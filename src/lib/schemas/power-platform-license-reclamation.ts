import { z } from 'zod'

export const RECLAMATION_DAYS_DEFAULT = 90
export const RECLAMATION_DAYS_MIN = 1
export const RECLAMATION_DAYS_MAX = 730
export const RECLAMATION_DAY_PRESETS = [30, 60, 90, 180] as const

/**
 * Whole days from 1 to 730, digits only. Rejecting `1e2`, ` 90`, `+5`, and `9.5` here keeps
 * the shareable URL parameter and the custom input to one unambiguous spelling.
 */
export const ReclamationDaysSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/, `Enter a whole number of days from ${RECLAMATION_DAYS_MIN} to ${RECLAMATION_DAYS_MAX}.`)
  .transform(Number)
  .pipe(
    z
      .number()
      .int()
      .min(RECLAMATION_DAYS_MIN, `Enter a whole number of days from ${RECLAMATION_DAYS_MIN} to ${RECLAMATION_DAYS_MAX}.`)
      .max(RECLAMATION_DAYS_MAX, `Enter a whole number of days from ${RECLAMATION_DAYS_MIN} to ${RECLAMATION_DAYS_MAX}.`),
  )

export type ParsedReclamationDays =
  | { ok: true; days: number }
  | { ok: false; message: string }

/** A missing or empty value means the default. Anything else must pass {@link ReclamationDaysSchema}. */
export function parseReclamationDays(raw: string | null | undefined): ParsedReclamationDays {
  if (raw === null || raw === undefined || raw === '') return { ok: true, days: RECLAMATION_DAYS_DEFAULT }
  const parsed = ReclamationDaysSchema.safeParse(raw)
  if (parsed.success) return { ok: true, days: parsed.data }
  return { ok: false, message: parsed.error.issues[0]?.message ?? 'Enter a valid number of days.' }
}
