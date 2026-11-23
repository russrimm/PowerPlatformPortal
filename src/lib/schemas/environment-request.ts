import { z } from 'zod'

/**
 * Schema for requesting a new Power Platform environment.
 *
 * Form fields are mapped to the Power Platform API CreateEnvironmentRequest
 * (2024-10-01) by the request route. Approval metadata and post-create
 * preferences are kept separately from that provisioning payload. The Logic
 * App performs the privileged provisioning call after approval.
 *
 * References:
 * - https://learn.microsoft.com/rest/api/power-platform/environmentmanagement/environment-provisioning/provision-new-environment
 * - https://learn.microsoft.com/power-platform/admin/create-environment
 */

export const EnvironmentTypeSchema = z.enum([
  'Production',
  'Sandbox',
  'Trial',
  'Developer',
])

export type EnvironmentType = z.infer<typeof EnvironmentTypeSchema>

export const PAYG_ENVIRONMENT_TYPES: ReadonlySet<EnvironmentType> = new Set(['Production', 'Sandbox'])

export const EnvironmentCadenceSchema = z.enum(['Frequent', 'Moderate'])

const GuidSchema = z
  .string()
  .trim()
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
    'Must be a valid GUID',
  )

const OptionalGuid = z.union([GuidSchema, z.literal('')]).optional()

const DataverseSchema = z.object({
  languageCode: z
    .string()
    .trim()
    .regex(/^\d{4}$/, 'Language LCID must be a 4-digit number (e.g. 1033 for en-US)'),
  currencyCode: z
    .string()
    .trim()
    .length(3, 'Currency code must be a 3-letter ISO code (e.g. USD)')
    .regex(/^[A-Z]{3}$/, 'Currency code must be uppercase letters (e.g. USD)'),
  securityGroupId: OptionalGuid,
  domain: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(
      /^[a-z][a-z0-9-]*[a-z0-9]$/i,
      'Domain may contain letters, digits and hyphens, must start with a letter and not end with a hyphen.',
    )
    .optional(),
  templates: z.array(z.string().trim().min(1)).max(20).optional(),
})

export const EnvironmentRequestSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, 'Display name is required')
    .max(60, 'Display name must be 60 characters or fewer'),
  description: z.string().trim().max(2000).optional(),
  environmentType: EnvironmentTypeSchema,
  location: z
    .string()
    .trim()
    .min(1, 'Location is required (e.g. unitedstates, europe)'),
  azureRegion: z.string().trim().min(1).optional(),
  cadence: EnvironmentCadenceSchema.optional(),
  environmentGroupId: OptionalGuid,
  billingPolicyId: OptionalGuid,
  ownerId: OptionalGuid,
  releaseCycle: z.enum(['Early', 'GA']).optional(),
  allowBingSearch: z.boolean().optional(),
  allowMovingDataAcrossRegions: z.boolean().optional(),
  provisionDataverse: z.boolean(),
  dataverse: DataverseSchema.optional(),
  // Contact information captured for the Logic App so it can notify the
  // requester / route to an approval flow.
  //
  // `name` and `email` are injected server-side from the authenticated Entra
  // session and are therefore optional on the wire. They are required at the
  // schema level so the Logic App can always rely on them being present after
  // the server merges in the session identity.
  requester: z.object({
    name: z.string().trim().min(1).max(128),
    email: z.string().trim().email('A valid email is required'),
    businessJustification: z.string().trim().min(10).max(2000),
  }),
}).superRefine((data, ctx) => {
  if (data.provisionDataverse && !data.dataverse) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dataverse'],
      message:
        'Dataverse details (language and currency) are required when provisioning a Dataverse database.',
    })
  }
  if (data.environmentType === 'Developer' && !data.ownerId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ownerId'],
      message: 'Select an Entra ID user to own a Developer environment.',
    })
  }
  // Pay-as-you-go billing policies can only be linked to Production and
  // Sandbox environments:
  // https://learn.microsoft.com/power-platform/admin/pay-as-you-go-overview
  if (data.billingPolicyId && !PAYG_ENVIRONMENT_TYPES.has(data.environmentType)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['billingPolicyId'],
      message: 'Pay-as-you-go billing is available only for Production and Sandbox environments.',
    })
  }
})

export type EnvironmentRequest = z.infer<typeof EnvironmentRequestSchema>
