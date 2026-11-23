import { z } from "zod"

export const AuditLogRecordSchema = z
  .object({
    id: z.string().min(1).optional(),
    recordId: z.string().min(1).optional(),
    activityDateTime: z.string().datetime().optional(),
    operation: z.string().min(1).optional(),
    service: z.string().min(1).optional(),
    userId: z.string().min(1).optional(),
    userPrincipalName: z.string().min(1).optional(),
    category: z.string().min(1).optional(),
    resultStatus: z.string().min(1).optional(),
    raw: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough()

export const AuditLogBatchSchema = z.object({
  queryId: z.string().min(1).optional(),
  source: z.enum(["graph", "power-platform", "manual"]).optional(),
  records: z.array(AuditLogRecordSchema).min(1),
})

export const AuditLogQuerySchema = z.object({
  start: z.string().datetime().optional(),
  end: z.string().datetime().optional(),
  service: z.string().min(1).optional(),
  operation: z.string().min(1).optional(),
  category: z.string().trim().min(1).max(120).optional(),
  resultStatus: z.string().trim().min(1).max(60).optional(),
  services: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  actor: z.string().min(1).optional(),
  targetId: z.string().min(1).optional(),
  targetType: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  continuationToken: z.string().min(1).optional(),
})
