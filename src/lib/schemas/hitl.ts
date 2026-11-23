import { z } from 'zod'

import { assertExternalUrl } from '@/lib/validators'

export const HITL_NOTIFICATION_HOST_SUFFIXES = [
  '.powerplatform.com',
  '.azure-apim.net',
  '.logic.azure.com',
] as const

export function assertHitlNotificationUrl(value: string): URL {
  return assertExternalUrl(value, {
    allowedHostSuffixes: [...HITL_NOTIFICATION_HOST_SUFFIXES],
    allowedProtocols: ['https:'],
  })
}

export const HitlInputFieldSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  type: z.enum(['text', 'number', 'date', 'time', 'choiceset']).default('text'),
  placeholder: z.string().max(300).optional(),
  isRequired: z.boolean().optional(),
  items: z.array(z.string().max(200)).optional(),
  isMultiSelect: z.boolean().optional(),
})

export const HitlSubscriptionBodySchema = z.object({
  notificationUrl: z
    .string()
    .url()
    .max(2048)
    .refine((value) => {
      try {
        assertHitlNotificationUrl(value)
        return true
      } catch {
        return false
      }
    }, {
      message: 'notificationUrl must be an approved HTTPS Power Platform callback URL',
    }),
  body: z.object({
    title: z.string().min(1).max(240),
    message: z.string().max(4000).optional(),
    assignedTo: z.string().trim().toLowerCase().email().max(320).optional(),
    inputs: z.array(HitlInputFieldSchema).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
})

export const HitlDecisionSchema = z.enum(['approved', 'rejected', 'needs-info'])

export const HitlResponseSchema = z.object({
  decision: HitlDecisionSchema,
  responseText: z.string().min(1).max(4000),
  response: z.record(z.string(), z.unknown()).optional(),
})

export type HitlInputField = z.infer<typeof HitlInputFieldSchema>
export type HitlDecision = z.infer<typeof HitlDecisionSchema>
export type HitlSubscriptionBody = z.infer<typeof HitlSubscriptionBodySchema>
export type HitlResponse = z.infer<typeof HitlResponseSchema>