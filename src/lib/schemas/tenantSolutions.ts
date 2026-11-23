import { z } from 'zod'
import { GuidSchema } from '@/lib/schemas/primitives'

export const SolutionEnvironmentSchema = z.object({
  tenantId: GuidSchema,
  environmentId: z.string().regex(/^(?:Default-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
}).strict()

export const TenantSolutionsQuerySchema = SolutionEnvironmentSchema.partial({ environmentId: true }).extend({
  operationId: GuidSchema.optional(),
}).strict().refine(value => !value.operationId || !!value.environmentId)

export const InventorySolutionSchema = z.object({
  solutionid: GuidSchema,
  uniquename: z.string().min(1).max(128),
  friendlyname: z.string(),
  version: z.string(),
  ismanaged: z.boolean(),
})

export const InventoryEnvironmentSchema = z.object({
  environmentId: SolutionEnvironmentSchema.shape.environmentId,
  displayName: z.string(),
  hasDataverse: z.boolean(),
})

export const TenantSolutionInventorySchema = z.object({
  tenantId: GuidSchema,
  environmentId: SolutionEnvironmentSchema.shape.environmentId.optional(),
  environments: z.array(InventoryEnvironmentSchema),
  solutions: z.array(InventorySolutionSchema),
  complete: z.boolean(),
  checkedAt: z.string(),
})

const solutionName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,127}$/)
export const TenantSolutionActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('export'),
    scope: SolutionEnvironmentSchema,
    solutionId: GuidSchema,
    solutionName,
    version: z.string().min(1).max(64),
  }).strict(),
  z.object({
    action: z.literal('download'),
    scope: SolutionEnvironmentSchema,
    exportJobId: GuidSchema,
  }).strict(),
  z.object({
    action: z.literal('import'),
    scope: SolutionEnvironmentSchema,
    source: SolutionEnvironmentSchema,
    importJobId: GuidSchema,
    solutionName,
    version: z.string().min(1).max(64),
    // Ten MiB decoded; keep the transfer bounded and in memory, never on disk.
    customizationFile: z.base64().min(4).max(13_981_016),
    confirmedEnvironmentId: SolutionEnvironmentSchema.shape.environmentId,
  }).strict(),
])

export type SolutionEnvironment = z.infer<typeof SolutionEnvironmentSchema>
export type InventorySolution = z.infer<typeof InventorySolutionSchema>
export type TenantSolutionInventory = z.infer<typeof TenantSolutionInventorySchema>
export type TenantSolutionAction = z.infer<typeof TenantSolutionActionSchema>
