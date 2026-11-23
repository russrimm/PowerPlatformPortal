import { z } from 'zod'

/**
 * Schemas for the Microsoft Entra directory routes.
 */

/**
 * POST /api/graph/get-users-by-ids
 *
 * `ids` is forwarded verbatim to Graph `directoryObjects/getByIds`. The route
 * previously accepted any array and any element type; typing the elements as
 * strings matches what Graph will actually accept, and the 1000-item cap is the
 * documented request limit for that endpoint, so neither rejects a call that
 * works today.
 *
 * `ids` stays optional because the route answers an empty array with
 * `{ value: [] }` rather than an error, and callers rely on that.
 *
 * @see https://learn.microsoft.com/graph/api/directoryobject-getbyids
 */
export const GetUsersByIdsSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(256)).max(1000).optional(),
})

/**
 * PATCH /api/enterprise-applications/[id]/toggle-enabled
 *
 * Disables or re-enables user sign-in for a service principal. The route
 * already rejected a non-boolean `accountEnabled`; this states the same
 * contract as a schema.
 */
export const ServicePrincipalToggleEnabledSchema = z.object({
  accountEnabled: z.boolean(),
})

/**
 * POST /api/groups/[id]/owners
 *
 * `ownerId` is the object ID of the directory object (user or service
 * principal) to add as a group owner. It is interpolated into the
 * `directoryObjects/{id}` `@odata.id` reference sent to Graph, so it must be a
 * GUID.
 *
 * @see https://learn.microsoft.com/graph/api/group-post-owners
 */
export const AddGroupOwnerSchema = z.object({
  ownerId: z.string().uuid(),
})

/**
 * PATCH /api/users/[id]
 *
 * The user profile editor and the enable/disable toggle are the only callers.
 * The route previously forwarded any body to Graph, so a caller could set any
 * writable user property. Unknown properties are now rejected. Graph's
 * documented limits bound the strings.
 *
 * `accountEnabled` and `passwordProfile` are the same writes as the
 * `/api/users/[id]/actions` account-state and password-reset actions, so the
 * route requires the same `rbac.manage` permission for them.
 *
 * @see https://learn.microsoft.com/graph/api/user-update
 */
export const UserUpdateSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(256).optional(),
  jobTitle: z.string().max(128).optional(),
  department: z.string().max(64).optional(),
  officeLocation: z.string().max(128).optional(),
  mobilePhone: z.string().max(64).optional(),
  accountEnabled: z.boolean().optional(),
  passwordProfile: z.strictObject({
    password: z.string().min(8).max(256),
    forceChangePasswordNextSignIn: z.boolean().optional(),
  }).optional(),
}).refine(update => Object.keys(update).length > 0, 'At least one property is required')

/** Properties whose change needs the same permission as the Users workspace actions. */
export const PRIVILEGED_USER_UPDATE_FIELDS = ['accountEnabled', 'passwordProfile'] as const

export const ApplicationAddPasswordRequestSchema = z.object({
  displayName: z.string().max(256).optional(),
  endDateTime: z.string().max(64).optional(),
})

export type ApplicationAddPasswordRequest = z.infer<typeof ApplicationAddPasswordRequestSchema>

const LicenseAssignmentSchema = z.looseObject({
  skuId: z.string().min(1).max(128),
  disabledPlans: z.array(z.string().min(1).max(128)).max(512).optional(),
})

export const UserAssignLicenseRequestSchema = z.object({
  addLicenses: z.array(LicenseAssignmentSchema).max(100).optional(),
  removeLicenses: z.array(z.string().min(1).max(128)).max(100).optional(),
})

export type UserAssignLicenseRequest = z.infer<typeof UserAssignLicenseRequestSchema>

export const CreateUserRequestSchema = z.looseObject({
  accountEnabled: z.boolean().optional(),
  displayName: z.string().max(256).optional(),
  mailNickname: z.string().max(256).optional(),
  userPrincipalName: z.string().max(320).optional(),
  passwordProfile: z.looseObject({
    forceChangePasswordNextSignIn: z.boolean().optional(),
    password: z.string().min(1).max(256).optional(),
  }).optional(),
  groupIds: z.array(z.string().min(1).max(128)).max(100).optional(),
})

export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>

export const GroupCreateRequestSchema = z.object({
  displayName: z.string().max(256).optional(),
  mailNickname: z.string().max(128).optional(),
  description: z.string().max(1024).optional(),
  groupTypes: z.array(z.string().max(64)).max(10).optional(),
  mailEnabled: z.boolean().optional(),
  securityEnabled: z.boolean().optional(),
  membershipRule: z.string().max(4096).optional(),
  membershipRuleProcessingState: z.string().max(32).optional(),
})

export type GroupCreateRequest = z.infer<typeof GroupCreateRequestSchema>

const NullableStringSchema = z.union([z.string(), z.null()])

export const GroupUpdateRequestSchema = z.object({
  displayName: NullableStringSchema.optional(),
  description: NullableStringSchema.optional(),
  mailNickname: NullableStringSchema.optional(),
  visibility: NullableStringSchema.optional(),
  allowExternalSenders: z.boolean().optional(),
  autoSubscribeNewMembers: z.boolean().optional(),
})

export type GroupUpdateRequest = z.infer<typeof GroupUpdateRequestSchema>

export const InviteGuestRequestSchema = z.looseObject({
  invitedUserEmailAddress: z.string().max(320).optional(),
  inviteRedirectUrl: z.string().max(2048).optional(),
  invitedUserDisplayName: z.string().max(256).optional(),
  sendInvitationMessage: z.boolean().optional(),
  invitedUserMessageInfo: z.looseObject({
    customizedMessageBody: z.string().max(4000).optional(),
    messageLanguage: z.string().max(32).optional(),
  }).optional(),
})

export type InviteGuestRequest = z.infer<typeof InviteGuestRequestSchema>

export const BulkInviteRequestSchema = z.looseObject({
  invites: z.array(z.looseObject({
    email: z.string().max(320),
    displayName: z.string().max(256).optional(),
  })).max(50).optional(),
  inviteRedirectUrl: z.string().max(2048).optional(),
  sendInvitationMessage: z.boolean().optional(),
  customizedMessageBody: z.string().max(4000).optional(),
})

export type BulkInviteRequest = z.infer<typeof BulkInviteRequestSchema>