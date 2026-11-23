import { z } from 'zod'

import { BracedGuidSchema } from '@/lib/schemas/primitives'
import { dataverseUrlSchema } from '@/lib/validators'

/**
 * Dataverse row IDs are GUIDs by shape but not RFC 4122 UUIDs by content: many
 * are sequential (COMB) values whose version and variant nibbles fall outside
 * the ranges the RFC reserves. Zod 4 tightened `z.string().uuid()` to enforce
 * those nibbles, so it rejects real `solutionid` and app IDs and the caller sees
 * an opaque "Invalid request" instead of their delete succeeding. `BracedGuidSchema`
 * from primitives is the lenient shape check, and it also normalizes the braces
 * Dataverse wraps these IDs in.
 */

export const DataverseSolutionDeleteSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  solutionId: BracedGuidSchema,
  solutionName: z.string().trim().min(1).max(200),
})

export const DataverseAppDeleteSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  appId: BracedGuidSchema,
  appName: z.string().trim().min(1).max(200).optional(),
})
