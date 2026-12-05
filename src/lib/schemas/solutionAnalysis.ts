import { z } from 'zod'
import { GuidSchema } from '@/lib/schemas/primitives'
import { SolutionEnvironmentSchema } from '@/lib/schemas/tenantSolutions'

/** Request and response shapes for the solution analysis routes. */

export const AnalysisCatalogQuerySchema = SolutionEnvironmentSchema.required({ environmentId: true })

export const AnalysisRunRequestSchema = z.object({
  tenantId: GuidSchema,
  environmentId: SolutionEnvironmentSchema.shape.environmentId,
  solutionId: GuidSchema,
  /** Export the unmanaged solution through Dataverse to analyze formulas, flows and themes. */
  includePackage: z.boolean(),
}).strict()

export type AnalysisRunRequest = z.infer<typeof AnalysisRunRequestSchema>

export const CatalogSolutionSchema = z.object({
  solutionId: GuidSchema,
  uniqueName: z.string(),
  displayName: z.string(),
  version: z.string(),
  managed: z.boolean(),
  publisher: z.string().optional(),
  publisherPrefix: z.string().optional(),
  installedOn: z.string().optional(),
  modifiedOn: z.string().optional(),
  componentCount: z.number().int().min(0).optional(),
})

export const AnalysisCatalogSchema = z.object({
  tenantId: GuidSchema,
  environmentId: SolutionEnvironmentSchema.shape.environmentId,
  solutions: z.array(CatalogSolutionSchema),
  /** False when the solution list was cut short, so it must not be read as the full inventory. */
  complete: z.boolean(),
  /** Whether component counts could be read for the list. */
  componentCounts: z.enum(['ok', 'unavailable']),
  checkedAt: z.string(),
})

export type CatalogSolution = z.infer<typeof CatalogSolutionSchema>
export type AnalysisCatalog = z.infer<typeof AnalysisCatalogSchema>

export const AnalysisStageSchema = z.enum(['connect', 'metadata', 'export', 'analyze', 'done'])

/** One line of the streamed run response. */
export type AnalysisStreamEvent =
  | { type: 'stage'; stage: z.infer<typeof AnalysisStageSchema>; detail: string }
  | { type: 'result'; result: unknown }
  | { type: 'error'; status: number; body: Record<string, unknown> }
