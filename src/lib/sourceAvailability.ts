import { z } from 'zod'

/** Completeness is relative to the producer's documented query, not the tenant. */
export const SourceAvailabilitySchema = z.object({
  available: z.boolean(),
  complete: z.boolean(),
  pagesFetched: z.number().int().nonnegative().optional(),
  limitReached: z.boolean().optional(),
  status: z.number().int().min(400).max(599).optional(),
  consentRequired: z.boolean().optional(),
})

export type SourceAvailability = z.infer<typeof SourceAvailabilitySchema>

/** Copy only verified transport fields, never exception text or upstream bodies. */
export function unavailableSource(error: unknown): SourceAvailability {
  const source: SourceAvailability = { available: false, complete: false }
  if (typeof error !== 'object' || error === null) return source
  const status = 'status' in error ? error.status : 'statusCode' in error ? error.statusCode : undefined
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 600) source.status = status
  if ('consentRequired' in error && error.consentRequired === true) {
    source.consentRequired = true
    source.status = 401
  }
  return source
}
