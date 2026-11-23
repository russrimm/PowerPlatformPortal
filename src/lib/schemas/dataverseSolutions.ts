import { z } from 'zod'

import { BracedGuidSchema, GuidSchema } from '@/lib/schemas/primitives'
import { SolutionImportRequestSchema } from '@/lib/schemas/solutionImport'
import { dataverseUrlSchema, normalizeDataverseUrl } from '@/lib/validators'

/**
 * Dataverse row IDs are GUIDs by shape but not RFC 4122 UUIDs by content: many
 * are sequential (COMB) values whose version and variant nibbles fall outside
 * the ranges the RFC reserves. Zod 4 tightened `z.string().uuid()` to enforce
 * those nibbles, so it rejects real solution, component and async-operation IDs
 * and the caller sees an opaque "Invalid request" instead of their result. Use
 * the lenient `GuidSchema` shape check.
 */

const SolutionUniqueNameSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z][A-Za-z0-9_]*$/)
const BooleanQuerySchema = z.enum(['true', 'false']).default('false').transform((value) => value === 'true')
const NormalizedDataverseUrlSchema = dataverseUrlSchema.transform((value) => normalizeDataverseUrl(value) ?? value)

export const DataverseClonePatchSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  displayName: z.string().trim().min(1).max(200),
  parentSolutionUniqueName: SolutionUniqueNameSchema,
  versionNumber: z.string().trim().regex(/^\d{1,5}(?:\.\d{1,5}){3}$/),
})

export const DataversePublishAllSchema = z.object({ instanceUrl: dataverseUrlSchema }).strict()

/**
 * `StageAndUpgrade` imports a solution file, stages it as a holding solution and
 * applies the upgrade in one step, so it takes the same file payload as an import
 * rather than a solution name. `convertToManaged` is obsolete and not accepted.
 */
export const DataverseStageUpgradeSchema = z
  .object({
    instanceUrl: NormalizedDataverseUrlSchema,
    customizationFile: SolutionImportRequestSchema.shape.customizationFile,
    importJobId: GuidSchema,
    overwriteUnmanagedCustomizations: z.boolean().optional().default(false),
    publishWorkflows: z.boolean().optional().default(true),
    skipProductUpdateDependencies: z.boolean().optional().default(false),
  })
  .strict()

/** `CloneAsSolution` rolls a solution and all of its patches into a new, higher-versioned solution. */
export const DataverseCloneSolutionSchema = z
  .object({
    instanceUrl: NormalizedDataverseUrlSchema,
    displayName: z.string().trim().min(1).max(200),
    parentSolutionUniqueName: SolutionUniqueNameSchema,
    versionNumber: z.string().trim().regex(/^\d{1,5}(?:\.\d{1,5}){1,3}$/),
  })
  .strict()

export const DataverseSolutionDetailsQuerySchema = z.object({
  instanceUrl: NormalizedDataverseUrlSchema,
  include: z.enum(['dependencies']).optional(),
  refresh: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
})

export const DataverseSolutionHistoryQuerySchema = z.object({
  instanceUrl: NormalizedDataverseUrlSchema,
  // Interpolated into an OData string literal, so only a GUID is accepted.
  solutionId: BracedGuidSchema,
  refresh: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
})

export const DataverseAddComponentSchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
    solutionUniqueName: SolutionUniqueNameSchema,
    componentId: GuidSchema,
    componentType: z.number().int().min(1).max(100_000),
    addRequiredComponents: z.boolean().default(false),
    doNotIncludeSubcomponents: z.boolean().default(false),
    includedComponentSettingsValues: z.array(z.string().max(1024)).max(1000).nullable().default(null),
  })
  .strict()

export const DataverseRemoveComponentSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  solutionUniqueName: SolutionUniqueNameSchema,
  componentId: GuidSchema,
  componentType: z.number().int().min(1).max(100_000),
})

export const DataversePublishXmlSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  parameterXml: z.string().trim().min(1).max(1_000_000),
})

export const DataverseExportQuerySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  solutionName: SolutionUniqueNameSchema,
  managed: BooleanQuerySchema,
  exportAutoNumberingSettings: BooleanQuerySchema,
  exportCalendarSettings: BooleanQuerySchema,
  exportCustomizationSettings: BooleanQuerySchema,
  exportEmailTrackingSettings: BooleanQuerySchema,
  exportGeneralSettings: BooleanQuerySchema,
  exportMarketingSettings: BooleanQuerySchema,
  exportOutlookSynchronizationSettings: BooleanQuerySchema,
  exportRelationshipRoles: BooleanQuerySchema,
  exportIsvConfig: BooleanQuerySchema,
  exportSales: BooleanQuerySchema,
  exportExternalApplications: BooleanQuerySchema,
})

export const DataverseSolutionAnalysisSchema = DataverseExportQuerySchema
  .pick({ instanceUrl: true, solutionName: true })
  .extend({
    solutionDisplayName: z.string().max(256).optional(),
    managed: z.boolean().default(false),
  })
  .strict()

export const DataverseAsyncOperationQuerySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  asyncOperationId: GuidSchema,
})

export const DataverseImportStatusQuerySchema = DataverseAsyncOperationQuerySchema.extend({
  importJobId: GuidSchema.optional(),
})

export const DataverseExportDownloadQuerySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  exportJobId: GuidSchema,
  solutionName: SolutionUniqueNameSchema.default('solution'),
  managed: BooleanQuerySchema,
})

export const DataverseSourceAppsQuerySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  solutionId: GuidSchema,
})

export const DataverseDeletePromoteSchema = z.object({
  instanceUrl: NormalizedDataverseUrlSchema,
  solutionName: z.string().trim().min(1).max(128),
})

export type DataverseDeletePromoteInput = z.infer<typeof DataverseDeletePromoteSchema>
