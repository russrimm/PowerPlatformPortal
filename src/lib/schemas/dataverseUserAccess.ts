import { z } from 'zod'

import { GUID_RE, dataverseUrlSchema } from '@/lib/validators'

const guidSchema = z.string().regex(GUID_RE, 'Expected a GUID')

export const UserAccessQuerySchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
    userId: guidSchema,
  })
  .strict()

export const UserSearchQuerySchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
    q: z.string().trim().min(2, 'Enter at least 2 characters').max(100),
  })
  .strict()

export const TeamRolesQuerySchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
  })
  .strict()

export const MAX_TEAM_ROLE_CHANGES = 25

/**
 * Query for the team membership list. `teamId` is interpolated into the Web API
 * path as `teams(<teamId>)`, so it must be a bare GUID; `$top` is bounded to the
 * Dataverse page-size ceiling. `$select` and `$orderby` travel as encoded query
 * values, so a length cap is enough.
 */
export const DataverseTeamMembersQuerySchema = z.object({
  instanceUrl: dataverseUrlSchema,
  teamId: guidSchema,
  $top: z
    .string()
    .regex(/^\d{1,4}$/, 'Expected an integer from 1 to 5000')
    .refine((value) => Number(value) >= 1 && Number(value) <= 5000, 'Expected an integer from 1 to 5000')
    .optional(),
  $select: z.string().min(1).max(500).optional(),
  $orderby: z.string().min(1).max(200).optional(),
  count: z.enum(['true', 'false']).optional(),
  countOnly: z.enum(['true', 'false']).optional(),
})

const roleIdListSchema = z.array(guidSchema).max(MAX_TEAM_ROLE_CHANGES).default([])

export const UpdateTeamRolesSchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
    add: roleIdListSchema,
    remove: roleIdListSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.add.length + value.remove.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'Select at least one role to add or remove', path: ['add'] })
    }
    const seen = new Set<string>()
    for (const id of [...value.add, ...value.remove]) {
      const key = id.toLowerCase()
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', message: 'Each role may appear only once', path: ['remove'] })
        return
      }
      seen.add(key)
    }
  })

export type UpdateTeamRolesInput = z.infer<typeof UpdateTeamRolesSchema>
