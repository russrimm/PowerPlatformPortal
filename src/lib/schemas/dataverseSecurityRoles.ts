import { z } from 'zod'

import { dataverseUrlSchema } from '@/lib/validators'

const guidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'Expected a GUID')

const privilegeNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_]+$/, 'Privilege names may only contain letters, digits, and underscores')

/** `None` removes the privilege from the role entirely. */
export const privilegeDepthSchema = z.enum(['None', 'Basic', 'Local', 'Deep', 'Global'])

export const roleNameSchema = z.string().trim().min(1).max(100)
const roleDescriptionSchema = z.string().trim().max(2000)

export const CreateSecurityRoleSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  name: roleNameSchema,
  description: roleDescriptionSchema.optional(),
  businessUnitId: guidSchema.optional(),
  /** 0 = team privileges only, 1 = direct user (Basic) access level and team privileges. */
  isInherited: z.union([z.literal(0), z.literal(1)]).optional(),
})

export const UpdateRolePrivilegesSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  roleId: guidSchema,
  changes: z
    .array(
      z.object({
        privilegeName: privilegeNameSchema,
        depth: privilegeDepthSchema,
      }),
    )
    .min(1)
    .max(2000),
})

export const CopySecurityRoleSchema = z
  .object({
    sourceInstanceUrl: dataverseUrlSchema,
    sourceRoleId: guidSchema,
    targetInstanceUrl: dataverseUrlSchema,
    /** Defaults to the source role name. */
    targetRoleName: roleNameSchema.optional(),
    /**
     * `create` fails when a role of the same name already exists in the target.
     * `overwrite` replaces the existing role's privilege set instead.
     */
    conflictBehavior: z.enum(['create', 'overwrite']).default('create'),
  })
  .refine((v) => v.sourceInstanceUrl !== v.targetInstanceUrl || Boolean(v.targetRoleName), {
    message: 'Copying within the same environment requires a different target role name',
    path: ['targetRoleName'],
  })

export type CreateSecurityRoleInput = z.infer<typeof CreateSecurityRoleSchema>
export type UpdateRolePrivilegesInput = z.infer<typeof UpdateRolePrivilegesSchema>
export type CopySecurityRoleInput = z.infer<typeof CopySecurityRoleSchema>
