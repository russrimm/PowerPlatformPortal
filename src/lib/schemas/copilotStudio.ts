import { z } from 'zod'

import { GuidSchema } from '@/lib/schemas/primitives'
import { dataverseUrlSchema } from '@/lib/validators'

/**
 * Dataverse row IDs are GUIDs by shape but not RFC 4122 UUIDs by content: many
 * are sequential (COMB) values whose version and variant nibbles fall outside
 * the ranges the RFC reserves. Zod 4 tightened `z.string().uuid()` to enforce
 * those nibbles, so it rejects real `botid` and `botcomponentid` values and the
 * caller sees an opaque "Invalid request" instead of their analytics. Use the
 * lenient `GuidSchema` shape check, which is what the Power Platform routes
 * elsewhere in the codebase already settled on.
 */

export const CopilotAnalyticsRequestSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  botId: GuidSchema,
  windowDays: z.number().int().min(1).max(90).optional().default(30),
  includeTests: z.boolean().optional().default(false),
})

export const CopilotComponentsRequestSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  botId: GuidSchema,
})

export const CopilotComponentsPatchSchema = CopilotComponentsRequestSchema.extend({
  componentId: GuidSchema,
  enabled: z.boolean(),
})
