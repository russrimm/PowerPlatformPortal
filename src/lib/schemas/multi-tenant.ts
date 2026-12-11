/**
 * Zod schemas for the multi-tenant management surface.
 */

import { z } from 'zod'

export const TenantIdSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, 'Invalid tenant GUID')

export const PortalRoleSchema = z.enum(['admin', 'operator', 'viewer'])

export const AddTenantSchema = z.object({
  tenantId: TenantIdSchema,
  displayName: z.string().trim().min(1).max(120),
  domain: z.string().trim().min(3).max(253).optional(),
  authMode: z.enum(['app-only', 'delegated']).default('app-only'),
  appOnlyClientId: z.string().trim().min(8).max(64).optional(),
  appOnlySecretRef: z
    .string()
    .trim()
    .min(1, 'Key Vault secret name is required')
    .max(127)
    .regex(/^[A-Za-z0-9-]+$/, 'Secret names may only contain letters, digits and hyphens')
    .optional(),
}).superRefine((input, ctx) => {
  if (input.authMode === 'app-only' && !input.appOnlySecretRef) {
    ctx.addIssue({ code: 'custom', path: ['appOnlySecretRef'], message: 'Key Vault secret name is required' })
  }
  if (input.authMode === 'delegated' && (input.appOnlyClientId || input.appOnlySecretRef)) {
    ctx.addIssue({ code: 'custom', path: ['authMode'], message: 'Delegated Azure browsing does not use app-only credentials' })
  }
})

export const RemoveTenantSchema = z.object({
  tenantId: TenantIdSchema,
})

export const SetActiveTenantSchema = z.object({
  tenantId: TenantIdSchema,
})

export const GrantRoleSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  tenantId: TenantIdSchema,
  role: PortalRoleSchema,
  // Optional identity binding: the verified tenant and object ID the assignment belongs to.
  identityTenantId: TenantIdSchema.optional(),
  objectId: TenantIdSchema.optional(),
}).superRefine((input, ctx) => {
  if (!!input.identityTenantId !== !!input.objectId) {
    ctx.addIssue({
      code: 'custom',
      path: [input.identityTenantId ? 'objectId' : 'identityTenantId'],
      message: 'identityTenantId and objectId must be provided together',
    })
  }
})

export const RevokeRoleSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  tenantId: TenantIdSchema,
})

export const UpnLookupSchema = z.object({
  upn: z.string().trim().min(3).max(256),
})

export const PropagateNamedLocationSchema = z.object({
  sourceTenantId: TenantIdSchema,
  namedLocationId: z.string().trim().min(1).max(128),
  targetTenantIds: z.array(TenantIdSchema).min(1).max(50),
})

export type AddTenantInput = z.infer<typeof AddTenantSchema>
export type GrantRoleInput = z.infer<typeof GrantRoleSchema>
export type RevokeRoleInput = z.infer<typeof RevokeRoleSchema>
export type PropagateNamedLocationInput = z.infer<typeof PropagateNamedLocationSchema>
