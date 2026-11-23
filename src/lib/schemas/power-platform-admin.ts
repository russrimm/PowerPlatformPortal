import { z } from 'zod'

import { BracedGuidSchema, GuidSchema, PathSegmentIdSchema } from '@/lib/schemas/primitives'
import { dataverseUrlSchema } from '@/lib/validators'

/**
 * Schemas for the destructive and state-changing Power Platform admin routes.
 *
 * Every identifier here ends up as a URL path segment on api.powerplatform.com,
 * api.flow.microsoft.com or an environment-scoped Power Apps host. The routes
 * already `encodeURIComponent` them, so these schemas are defence in depth
 * rather than the only guard — their job is to reject a wrong-shaped value at
 * the boundary with a field-level `issues` array, instead of forwarding it and
 * surfacing an opaque upstream 400 or 404.
 *
 * They are deliberately no stricter than what each route accepted before:
 * `PathSegmentIdSchema` matches `SAFE_SLUG_RE`, the guard the sibling `[id]`
 * routes already use, and covers every real Power Platform identifier shape.
 */

/**
 * A Power Platform environment ID.
 *
 * Kept as a path-segment identifier rather than a strict GUID: the platform has
 * historically used both a bare GUID and the `Default-<tenantGuid>` form, and a
 * route that rejects the latter would break a legitimate caller. Routes that
 * genuinely require a GUID (because they split it into an environment host)
 * still get that error from `buildEnvApiHost`.
 */
export const PowerPlatformEnvironmentIdSchema = PathSegmentIdSchema

/**
 * A Power Platform entitlement resource ID — a Copilot Studio agent, a storage
 * resource, and so on.
 *
 * Usually a GUID, but not always: the licensing API also reports friendly
 * identifiers such as `Copilot Agent`, so a GUID-only guard rejects resources
 * the tenant genuinely has. That means spaces have to be allowed, which rules
 * out `PathSegmentIdSchema`. Every consumer `encodeURIComponent`-escapes the
 * value, so this guard's job is to keep it bounded, free of control characters
 * and of the separators that survive encoding, and never a relative path
 * segment — `encodeURIComponent` leaves `..` intact, and it would otherwise
 * collapse a path segment when the URL is normalized.
 */
export const PowerPlatformResourceIdSchema = z
  .string()
  .trim()
  .min(1, 'Resource ID is required')
  .max(200, 'Resource ID is too long')
  .regex(/^[^\p{C}/\\?#]+$/u, 'Invalid resource ID')
  .refine((value) => value !== '.' && value !== '..', 'Invalid resource ID')

/**
 * Query string for DELETE /api/power-platform/environments/[environmentId]/delete
 *
 * `ValidateOnly` was previously compared with `=== 'true'`, so anything else —
 * including the string `'false'` and an absent parameter — meant "really
 * delete". The route still compares the same way, so the behaviour is unchanged.
 */
export const EnvironmentDeleteQuerySchema = z.object({
  ValidateOnly: z.string().max(16).optional(),
})

/** POST /api/power-platform/bots/admin-delete */
export const BotAdminDeleteSchema = z.object({
  botId: PathSegmentIdSchema,
  environmentId: PowerPlatformEnvironmentIdSchema,
})

/**
 * POST /api/power-platform/flows/delete
 *
 * `flowId` arrives braced (`{guid}`) from some Power Automate surfaces; the
 * route stripped the braces before its GUID check, and `BracedGuidSchema`
 * reproduces that normalization so the accepted set is unchanged.
 */
export const FlowDeleteSchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  flowId: BracedGuidSchema,
  flowName: z.string().trim().max(512).optional(),
})

/** POST /api/power-platform/apps/quarantine */
export const AppQuarantineSchema = z.object({
  appName: PathSegmentIdSchema,
  environmentId: PowerPlatformEnvironmentIdSchema,
  block: z.boolean(),
})

/** POST /api/power-platform/bots/quarantine */
export const BotQuarantineSchema = z.object({
  botId: PathSegmentIdSchema,
  environmentId: PowerPlatformEnvironmentIdSchema,
  quarantine: z.boolean(),
})

/** Copilot Studio botQuarantine response, API version 2024-10-01. */
export const BotQuarantineStatusSchema = z.object({
  isBotQuarantined: z.boolean(),
  lastUpdateTimeUtc: z.string().max(64).datetime({ offset: true }).nullable().optional(),
})

/** POST /api/power-platform/bots/delete */
export const BotDeleteSchema = z.object({
  botId: BracedGuidSchema,
  instanceUrl: dataverseUrlSchema,
})

/**
 * POST /api/power-platform/environments/[environmentId]/reset
 *
 * Every field is optional and passed straight through to the upstream reset
 * call, which owns the real contract for currency codes, language names and
 * template identifiers. The schema's job is to stop a non-object or a
 * non-array `templates` reaching it, not to re-specify Microsoft's API — so
 * `currency` and `language` stay loose records rather than invented shapes.
 */
export const EnvironmentResetSchema = z.object({
  currency: z.record(z.string(), z.unknown()).optional(),
  language: z.record(z.string(), z.unknown()).optional(),
  templates: z.array(z.string().trim().min(1).max(256)).optional(),
})

/** Path params for the environment-scoped admin routes. */
export const EnvironmentIdParamsSchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
})

/**
 * Path params for environment routes that already required a GUID-shaped ID.
 *
 * Kept separate from {@link EnvironmentIdParamsSchema} so adding a schema never
 * *loosens* an existing check: the reset route previously tested
 * `/^[0-9a-fA-F-]{36}$/`, and `GuidSchema` accepts every real environment ID
 * that pattern did while rejecting the malformed 36-character strings it let
 * through.
 */
export const EnvironmentGuidParamsSchema = z.object({
  environmentId: GuidSchema,
})

/** Path params for tenant-scope RBAC assignment deletion. */
export const RoleAssignmentIdParamsSchema = z.object({
  roleAssignmentId: z.string().trim().min(1).max(256),
})

/** POST /api/power-platform/environments/[environmentId]/apply-admin-role */
export const EnvironmentApplyAdminRoleSchema = z.object({
  userId: z.string().trim().min(1).max(512),
})

/** POST /api/power-platform/environments/[environmentId]/backup */
export const EnvironmentBackupSchema = z.preprocess(
  value => value ?? {},
  z.object({
    label: z.string().max(256).optional(),
  }),
)

/** POST /api/power-platform/environments/[environmentId]/copy */
export const EnvironmentCopySchema = z.object({
  targetEnvironmentId: PowerPlatformEnvironmentIdSchema,
  copyType: z.enum(['MinimalCopy', 'FullCopy']).default('MinimalCopy'),
  skipAuditData: z.boolean().default(false),
})

/** POST /api/power-platform/environments/[environmentId]/restore */
export const EnvironmentRestoreSchema = z.object({
  restorePointDateTime: z.string().min(1).max(128),
  targetEnvironmentName: z.string().max(256).optional(),
})

/** POST /api/power-platform/grant-spn-access */
export const GrantSpnAccessSchema = z.object({
  dataverseUrl: dataverseUrlSchema,
  applicationId: GuidSchema,
})

/** POST /api/power-platform/create-app-user */
export const CreateApplicationUserSchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  servicePrincipalAppId: GuidSchema,
})

export type EnvironmentApplyAdminRoleInput = z.infer<typeof EnvironmentApplyAdminRoleSchema>
export type EnvironmentBackupInput = z.infer<typeof EnvironmentBackupSchema>
export type EnvironmentCopyInput = z.infer<typeof EnvironmentCopySchema>
export type EnvironmentRestoreInput = z.infer<typeof EnvironmentRestoreSchema>
export type GrantSpnAccessInput = z.infer<typeof GrantSpnAccessSchema>
export type CreateApplicationUserInput = z.infer<typeof CreateApplicationUserSchema>
