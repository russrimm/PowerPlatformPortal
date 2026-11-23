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
