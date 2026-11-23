import { z } from 'zod'
import { GUID_RE } from '@/lib/validators'

export const ReadinessGuidSchema = z.string().regex(GUID_RE)
export const ReadinessEnvironmentIdSchema = z.string().refine(
  value => GUID_RE.test(value) || (value.startsWith('Default-') && GUID_RE.test(value.slice(8))),
  'Expected an environment GUID or Default-GUID',
)

export const EnvironmentSummarySchema = z.object({
  id: ReadinessEnvironmentIdSchema,
  displayName: z.string().min(1).max(500),
  instanceUrl: z.string().url().nullable(),
})
export type EnvironmentSummary = z.infer<typeof EnvironmentSummarySchema>

export const SolutionSummarySchema = z.object({
  id: ReadinessGuidSchema,
  uniqueName: z.string().min(1).max(256),
  displayName: z.string().min(1).max(500),
  version: z.string().min(1).max(100),
  isManaged: z.boolean(),
})
export type SolutionSummary = z.infer<typeof SolutionSummarySchema>

export const EnvironmentListResponseSchema = z.object({
  tenantId: ReadinessGuidSchema,
  environments: z.array(EnvironmentSummarySchema),
  complete: z.boolean(),
})
export type EnvironmentListResponse = z.infer<typeof EnvironmentListResponseSchema>

export const SolutionListResponseSchema = z.object({
  solutions: z.array(SolutionSummarySchema),
  complete: z.boolean(),
})
export type SolutionListResponse = z.infer<typeof SolutionListResponseSchema>

export const EvidenceFindingSchema = z.object({
  id: z.string(),
  category: z.enum(['solution', 'dependencies', 'connections', 'variables', 'configuration', 'history']),
  status: z.enum(['blocked', 'needs-configuration', 'incomplete', 'info']),
  title: z.string(),
  detail: z.string(),
  source: z.string(),
  affectedComponents: z.array(z.string()),
})
export type EvidenceFinding = z.infer<typeof EvidenceFindingSchema>

export const ReadinessAssessmentSchema = z.object({
  tenantId: ReadinessGuidSchema,
  source: EnvironmentSummarySchema,
  target: EnvironmentSummarySchema,
  solution: SolutionSummarySchema,
  capturedAt: z.string().datetime(),
  status: z.enum(['blocked', 'needs-configuration', 'evidence-incomplete', 'ready-for-review']),
  findings: z.array(EvidenceFindingSchema),
  complete: z.boolean(),
})
export type ReadinessAssessment = z.infer<typeof ReadinessAssessmentSchema>

export const EnvironmentListQuerySchema = z.object({
  tenant: ReadinessGuidSchema.optional(),
}).strict()
export const SolutionListQuerySchema = EnvironmentListQuerySchema.extend({
  environmentId: ReadinessEnvironmentIdSchema,
})
export const AssessmentQuerySchema = EnvironmentListQuerySchema.extend({
  sourceEnvironmentId: ReadinessEnvironmentIdSchema,
  targetEnvironmentId: ReadinessEnvironmentIdSchema,
  solutionId: ReadinessGuidSchema,
}).refine(value => value.sourceEnvironmentId.toLowerCase() !== value.targetEnvironmentId.toLowerCase(), {
  message: 'Source and target environments must differ',
})

export type EvidenceState = 'complete' | 'partial' | 'denied' | 'unsupported' | 'unavailable'
export interface Evidence<T> {
  state: EvidenceState
  items: T[]
}
export interface ComponentEvidence {
  id: string
  type: number
}
export interface DependencyEvidence {
  requiredId: string
  dependentId: string
  requiredType: number
}
export interface ConnectionEvidence {
  id: string
  logicalName: string
  displayName: string
  connectorId: string | null
  hasConnection: boolean
  isActive: boolean
}
export interface VariableEvidence {
  id: string
  schemaName: string
  displayName: string
  type: number
  // Presence is metadata only, including for secrets; it never proves validity.
  hasDefault: boolean | null
  hasCurrent: boolean | null
}
export interface WorkflowEvidence {
  id: string
  displayName: string
  connectionReferenceNames: string[]
  parsed: boolean
}
export interface ConfigurationEvidence {
  name: 'adminMode' | 'backgroundOperationsState' | 'type' | 'state'
  value: string
}
export interface ImportHistoryEvidence {
  id: string
  version: string | null
  startedAt: string
  status: 'started' | 'completed' | 'queued' | 'unknown'
  result: 'success' | 'failure' | 'unknown'
}
export interface AssessmentEvidence {
  tenantId: string
  source: EnvironmentSummary
  target: EnvironmentSummary
  solution: SolutionSummary
  capturedAt: string
  targetSolutions: Evidence<SolutionSummary>
  components: Evidence<ComponentEvidence>
  dependencies: Evidence<DependencyEvidence>
  sourceConnections: Evidence<ConnectionEvidence>
  targetConnections: Evidence<ConnectionEvidence>
  sourceVariables: Evidence<VariableEvidence>
  targetVariables: Evidence<VariableEvidence>
  workflows: Evidence<WorkflowEvidence>
  sourceConfiguration: Evidence<ConfigurationEvidence>
  targetConfiguration: Evidence<ConfigurationEvidence>
  history: Evidence<ImportHistoryEvidence>
}
