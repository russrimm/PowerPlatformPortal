import { z } from 'zod'
import { ReadinessEnvironmentIdSchema, ReadinessGuidSchema } from './contracts'

export const ReleaseQuerySchema = z.object({
  environmentId: ReadinessEnvironmentIdSchema,
  tenant: ReadinessGuidSchema.optional(),
}).strict()

export const EvaluationQuerySchema = ReleaseQuerySchema.extend({
  botId: ReadinessGuidSchema,
  testSetId: ReadinessGuidSchema.optional(),
  runId: ReadinessGuidSchema.optional(),
})

export type ReleaseQuery = z.infer<typeof ReleaseQuerySchema>
export type EvaluationQuery = z.infer<typeof EvaluationQuerySchema>

export const RELEASE_EVIDENCE_LINKS = {
  pipelines: 'https://make.powerapps.com/',
  pipelineDocs: 'https://learn.microsoft.com/en-us/power-platform/developer/pipelines/table-reference',
  pipelineHostDocs: 'https://learn.microsoft.com/en-us/power-platform/alm/custom-host-pipelines',
  evaluations: 'https://copilotstudio.microsoft.com/',
  evaluationDocs: 'https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/get-maker-evaluation-test-run',
  evaluationCliDocs: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/copilot-studio',
} as const

const timestamp = z.string().datetime({ offset: true }).nullable()
const count = z.number().int().nonnegative()
const baseEvidence = z.object({
  status: z.enum(['available', 'partial', 'unsupported']),
  environmentId: ReadinessEnvironmentIdSchema,
  retrievedAt: z.string().datetime(),
  notice: z.string(),
})

export const PipelineEvidenceSchema = baseEvidence.extend({
  rows: z.array(z.object({
    id: ReadinessGuidSchema,
    name: z.string(),
    artifactName: z.string().nullable(),
    artifactVersion: z.string().nullable(),
    startedAt: timestamp,
    endedAt: timestamp,
    stageStatus: z.string(),
    operation: z.string(),
    operationStatus: z.string(),
  })).max(100),
})
export type PipelineEvidence = z.infer<typeof PipelineEvidenceSchema>

export const EvaluationEvidenceSchema = baseEvidence.extend({
  botId: ReadinessGuidSchema,
  preview: z.literal(true),
  testSets: z.array(z.object({
    id: ReadinessGuidSchema,
    displayName: z.string(),
    state: z.enum(['Active', 'Inactive', 'Unknown']),
    totalTestCases: count.nullable(),
  })).max(100),
  runs: z.array(z.object({
    id: ReadinessGuidSchema,
    testSetId: ReadinessGuidSchema,
    state: z.enum(['Abandoned', 'Cancelled', 'Completed', 'Deleted', 'Failed', 'InProgress', 'Queued', 'Unknown']),
    startedAt: timestamp,
    endedAt: timestamp,
    totalTestCases: count.nullable(),
    returnedTestCases: count,
    passed: count,
    failed: count,
    errors: count,
    unknown: count,
    outcome: z.enum(['passed', 'failed', 'error', 'unverified']),
    partial: z.boolean(),
  })).max(100),
})
export type EvaluationEvidence = z.infer<typeof EvaluationEvidenceSchema>
