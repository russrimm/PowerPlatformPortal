import { z } from 'zod'
import { BracedGuidSchema, GuidSchema, PathSegmentIdSchema } from './primitives'
import { PowerPlatformEnvironmentIdSchema } from './power-platform-admin'

export const FlowRunOnlyUsersQuerySchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema.refine(value => value !== '.' && value !== '..'),
  flowId: z.union([BracedGuidSchema, PathSegmentIdSchema.refine(value => value !== '.' && value !== '..')]),
})

// Keep the provider's permission/principal metadata, not arbitrary flow content.
export const FlowRunOnlyUsersPageSchema = z.object({
  value: z.array(z.object({
    name: z.string().optional(),
    properties: z.object({
      roleName: z.string().optional(),
      principal: z.object({
        id: z.string().min(1),
        displayName: z.string().nullish(),
        email: z.string().nullish(),
        userPrincipalName: z.string().nullish(),
        type: z.string().nullish(),
      }),
    }),
  })),
  nextLink: z.string().nullish(),
  '@odata.nextLink': z.string().nullish(),
})

export const FlowDirectoryNamesSchema = z.object({
  value: z.array(z.object({
    id: GuidSchema,
    displayName: z.string().nullish(),
  })).max(1000),
})

export interface FlowRunOnlyUsersResponse {
  value: z.infer<typeof FlowRunOnlyUsersPageSchema>['value']
  complete: boolean
}
