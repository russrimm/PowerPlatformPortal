import { z } from 'zod'

const OptionalIsoDateTime = z.string().datetime().optional()

export const ChangeTimelineQuerySchema = z.object({
  start: OptionalIsoDateTime,
  end: OptionalIsoDateTime,
  days: z.coerce.number().int().min(1).max(90).optional(),
  service: z.string().trim().min(1).max(120).optional(),
  services: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  actor: z.string().trim().min(1).max(320).optional(),
  targetId: z.string().trim().min(1).max(500).optional(),
  targetType: z.string().trim().min(1).max(120).optional(),
  incidentTime: OptionalIsoDateTime,
  lookbackHours: z.coerce.number().int().min(1).max(168).optional(),
  horizonDays: z.coerce.number().int().min(1).max(365).optional(),
})

export const ChangeFreezeWindowInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    start: z.string().datetime(),
    end: z.string().datetime(),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((value) => Date.parse(value.start) < Date.parse(value.end), {
    path: ['end'],
    message: 'End must be after start',
  })
