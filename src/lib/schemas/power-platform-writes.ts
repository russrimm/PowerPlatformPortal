import { z } from 'zod'

import {
  PowerPlatformEnvironmentIdSchema,
} from '@/lib/schemas/power-platform-admin'
import { BracedGuidSchema, GuidSchema, PathSegmentIdSchema } from '@/lib/schemas/primitives'
import { dataverseUrlSchema } from '@/lib/validators'

const MAX_KQL_CHARS = 20_000
const MAX_FLOW_ANALYZE_MESSAGES = 50
const MAX_FLOW_ANALYZE_CONTENT_CHARS = 20_000
const MAX_FORWARDABLE_BODY_CHARS = 200_000
const MAX_STORAGE_SNAPSHOTS = 2_000

const PrincipalTypeSchema = z.enum(['User', 'Group', 'Tenant'])
const AppShareRoleNameSchema = z.enum(['CanView', 'CanEdit', 'CanShare'])
const DisableEnvironmentCodeSchema = z.enum([
  'NoValidLicense',
  'SuspendedLicense',
  'TrialExpiration',
  'UserRequested',
  'InstanceStateUpdated',
  'InactivityThreshold',
  'OperationsInitiated',
  'EnvironmentLifecycleOperation',
  'EnvironmentLoadManagement',
  'TenantPolicyEvaluation',
  'ViralOnlyCleanup',
  'EnterprisePolicyUnhealthy',
])
const EnvironmentSkuSchema = z.enum(['Production', 'Sandbox', 'Developer', 'Trial'])

const TrimmedOptionalString = (max: number) => z.string().trim().max(max).optional()

const FileSchema = z.custom<File>((value) => value instanceof File, {
  message: 'A solution .zip file is required in the "file" field.',
})

const SharePrincipalSchema = z.object({
  id: GuidSchema,
  email: z.string().trim().email().max(320).optional(),
  type: PrincipalTypeSchema.optional(),
  tenantId: GuidSchema.optional(),
})

const FlowSharePrincipalSchema = SharePrincipalSchema.extend({
  displayName: z.string().trim().max(256).optional(),
  type: z.enum(['User', 'Group']).optional(),
})

const AppSharePrincipalSchema = SharePrincipalSchema.extend({
  roleName: AppShareRoleNameSchema.optional(),
})

const teamDescriptionSchema = z.string().trim().max(4_000).optional()

function ensureSerializedSize(value: unknown, max: number, message: string, path: (string | number)[], ctx: z.RefinementCtx) {
  try {
    if (JSON.stringify(value).length > max) {
      ctx.addIssue({ code: 'custom', path, message })
    }
  } catch {
    ctx.addIssue({ code: 'custom', path, message: 'Value must be JSON serializable' })
  }
}

export const PowerAppsShareBodySchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  appName: PathSegmentIdSchema,
  add: z.array(AppSharePrincipalSchema).max(100).default([]),
  remove: z.array(SharePrincipalSchema).max(100).default([]),
  notify: z.boolean().optional().default(false),
}).superRefine((value, ctx) => {
  if (value.add.length === 0 && value.remove.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['add'],
      message: 'At least one principal in add or remove is required',
    })
  }
})

export const PowerAutomateShareBodySchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  flowId: z.union([BracedGuidSchema, PathSegmentIdSchema]),
  add: z.array(FlowSharePrincipalSchema).max(100).default([]),
  remove: z.array(FlowSharePrincipalSchema).max(100).default([]),
}).superRefine((value, ctx) => {
  if (value.add.length === 0 && value.remove.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['add'],
      message: 'At least one principal in add or remove is required',
    })
  }
})

export const CopilotStudioReassignBodySchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  botId: GuidSchema,
  newOwnerAadUserId: GuidSchema,
})

export const CopilotStudioInstructionReviewBodySchema = z.object({
  instructions: z.string().trim().min(1).max(30_000),
  agentName: z.string().trim().max(256).optional(),
})

export const CopilotStudioZipUploadSchema = z.object({
  file: FileSchema,
})

export const CopilotStudioAppInsightsBodySchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema.optional(),
  botId: GuidSchema.optional(),
  appInsightsConnectionString: z.string().max(4_096).optional().default(''),
  includeSensitiveInformation: z.boolean().optional().default(false),
  includeActivities: z.boolean().optional().default(false),
  includeActions: z.boolean().optional().default(false),
  networkIsolation: z.string().max(256).optional().default(''),
  errors: z.string().max(1_024).optional(),
})

export const CopilotStudioAppInsightsTelemetryBodySchema = z.object({
  query: z.string().trim().min(1).max(MAX_KQL_CHARS),
  days: z.number().int().min(1).max(365).optional().default(30),
  environmentId: PowerPlatformEnvironmentIdSchema.nullish(),
})

export const CopilotStudioDashboardTelemetryBodySchema = z.object({
  appId: GuidSchema,
  query: z.string().trim().min(1).max(MAX_KQL_CHARS),
})

export const DataverseTeamCreateBodySchema = z.object({
  name: z.string().trim().min(1).max(160),
  teamtype: z.number().int().min(0).max(3),
  membershiptype: z.number().int().min(0).max(10).optional(),
  description: teamDescriptionSchema,
  azureactivedirectoryobjectid: GuidSchema.optional(),
  administratorid: GuidSchema.optional(),
  businessunitid: GuidSchema.optional(),
})

export const DataverseTeamPatchBodySchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(4_000).optional(),
  membershiptype: z.number().int().min(0).max(10).optional(),
  azureactivedirectoryobjectid: GuidSchema.optional(),
  administratorid: GuidSchema.optional(),
  businessunitid: GuidSchema.optional(),
}).superRefine((value, ctx) => {
  if (Object.keys(value).length === 0) {
    ctx.addIssue({ code: 'custom', message: 'No updatable fields provided' })
  }
})

export const DataverseTeamMemberBodySchema = z.object({
  systemuserid: GuidSchema,
})

export const DataverseFlowLogDeleteBodySchema = z.object({
  flowlogIds: z.array(GuidSchema).min(1).max(5_000),
})

export const DataverseFlowLogCosmosQueryBodySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  limit: z.number().int().min(1).max(500).optional().default(100),
})

export const EnvironmentVariableUpdateBodySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  definitionId: GuidSchema,
  value: z.union([z.string(), z.number().finite(), z.boolean(), z.null()]),
  valueId: GuidSchema.nullish(),
})

export const EnvironmentStateBodySchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  action: z.enum(['enable', 'disable']),
  reason: z.string().trim().max(1_024).optional(),
  disableCode: DisableEnvironmentCodeSchema.optional(),
}).superRefine((value, ctx) => {
  if (value.action === 'disable' && !value.disableCode) {
    ctx.addIssue({
      code: 'custom',
      path: ['disableCode'],
      message: 'disableCode is required for disable action',
    })
  }
})

export const EnvironmentCreateBodySchema = z.object({
  location: z.string().trim().min(1).max(128),
  properties: z.object({
    displayName: z.string().trim().min(1).max(160),
    environmentSku: EnvironmentSkuSchema,
    description: TrimmedOptionalString(1_024),
    securityGroupId: GuidSchema.optional(),
    linkedEnvironmentMetadata: z.object({
      domainName: z.string().trim().min(1).max(64).optional(),
      baseLanguage: z.number().int().min(1).max(99_999).optional(),
      currency: z.object({
        code: z.string().trim().min(1).max(16),
      }).passthrough().optional(),
      templates: z.array(z.string().trim().min(1).max(256)).max(50).optional(),
      securityGroupId: GuidSchema.optional(),
    }).partial().optional(),
  }),
})

const TenantSettingUpdateSchema = z.object({
  key: z.string().trim().min(1).max(256).regex(/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*){0,3}$/),
  value: z.union([z.boolean(), z.number().finite(), z.string().max(256), z.null()]),
})

export const PowerPlatformTenantSettingsBodySchema = z.union([
  z.object({ updates: z.array(TenantSettingUpdateSchema).min(1).max(50) }),
  TenantSettingUpdateSchema,
])

export const PowerPlatformBillingPolicyParamsSchema = z.object({
  policyId: PathSegmentIdSchema,
})

/**
 * Create-billing-policy body (Power Platform licensing API 2024-10-01):
 * https://learn.microsoft.com/rest/api/power-platform/licensing/billing-policy/create-billing-policy
 * Unknown properties are rejected so only the documented contract is forwarded.
 */
export const PowerPlatformBillingPolicyCreateBodySchema = z.strictObject({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name must be 100 characters or fewer'),
  location: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9]{1,49}$/, 'Location must be a lowercase Power Platform geography such as unitedstates'),
  status: z.enum(['Enabled', 'Disabled']).default('Enabled'),
  billingInstrument: z.strictObject({
    subscriptionId: GuidSchema,
    resourceGroup: z
      .string()
      .trim()
      .regex(/^[\w.()-]{1,90}$/, 'Resource group may contain letters, numbers, underscores, periods, hyphens and parentheses')
      .refine((value) => !value.endsWith('.'), 'Resource group cannot end with a period'),
  }),
})

/**
 * Update-billing-policy body (2024-10-01 is a PUT that accepts only name and status):
 * https://learn.microsoft.com/rest/api/power-platform/licensing/billing-policy/update-billing-policy
 * Both fields are required so a PUT never replaces the omitted one with a default.
 */
export const PowerPlatformBillingPolicyUpdateBodySchema = z.strictObject({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name must be 100 characters or fewer'),
  status: z.enum(['Enabled', 'Disabled']),
})

export const SendToFlowBodySchema = z.object({
  flowUrl: z.string().trim().min(1).max(4_096),
  payload: z.unknown().optional(),
}).superRefine((value, ctx) => {
  ensureSerializedSize(value.payload, MAX_FORWARDABLE_BODY_CHARS, 'payload is too large', ['payload'], ctx)
})

export const FlowAnalyzeBodySchema = z.object({
  flowDefinition: z.unknown(),
  flowName: z.string().trim().max(256).optional(),
  modelName: z.string().trim().max(128).optional(),
  messages: z.array(z.object({
    role: z.string().trim().min(1).max(32),
    content: z.string().max(MAX_FLOW_ANALYZE_CONTENT_CHARS),
  })).max(MAX_FLOW_ANALYZE_MESSAGES).optional(),
  userMessage: z.string().trim().max(MAX_FLOW_ANALYZE_CONTENT_CHARS).optional(),
}).superRefine((value, ctx) => {
  if (value.flowDefinition === null || value.flowDefinition === undefined || value.flowDefinition === '') {
    ctx.addIssue({ code: 'custom', path: ['flowDefinition'], message: 'Flow definition is required' })
  }
})

export const ForwardablePowerPlatformBodySchema = z.record(z.string().min(1).max(128), z.unknown()).superRefine((value, ctx) => {
  if (Object.keys(value).length === 0) {
    ctx.addIssue({ code: 'custom', message: 'Request body is required' })
  }
  ensureSerializedSize(value, MAX_FORWARDABLE_BODY_CHARS, 'Request body is too large', [], ctx)
})

export const InventoryQueryBodySchema = z.object({
  queryType: z.enum(['environmentCount', 'ownerCount', 'recentResources']),
})

export const InventoryEnvironmentBodySchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
})

export const StorageSnapshotSchema = z.object({
  envId: z.string().trim().min(1).max(512),
  envName: z.string().trim().max(256).optional(),
  database: z.number().finite().nonnegative().nullable().optional(),
  log: z.number().finite().nonnegative().nullable().optional(),
  file: z.number().finite().nonnegative().nullable().optional(),
})

export const StorageHistoryBodySchema = z.object({
  snapshots: z.array(StorageSnapshotSchema).min(1).max(MAX_STORAGE_SNAPSHOTS),
})

export const ZipUploadFormSchema = z.object({
  file: FileSchema,
})
