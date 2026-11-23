import { z } from 'zod'

export const MANAGED_APPS_CLI_VERSION = '0.24.0'
export const MANAGED_APPS_SDK_VERSION = '0.5.14'
export const MANAGED_APPS_MAX_BODY_BYTES = 512 * 1024

export const ManagedAppSourceSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(500),
  appTsx: z.string().min(1).max(120_000),
  css: z.string().max(40_000),
}).strict()

export const ManagedAppScopeSchema = z.object({
  tenantId: z.uuid(),
  userId: z.uuid(),
  environmentId: z.uuid(),
}).strict()

export const ManagedAppStatusSchema = z.enum([
  'ready', 'building', 'creating', 'deploying', 'deployed', 'failed', 'unknown',
])

export const ManagedAppSchema = z.object({
  id: z.uuid(),
  environmentId: z.uuid(),
  displayName: z.string().min(1).max(80),
  description: z.string().max(500),
  status: ManagedAppStatusSchema,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  appId: z.string().min(1).max(200).nullable(),
  launchUrl: z.string().max(2048).nullable(),
  failureCode: z.enum([
    'build_failed', 'cli_signin_required', 'cli_identity_mismatch',
    'creation_unknown', 'deployment_unknown', 'worker_restarted',
    'invalid_cli_result', 'storage_failed',
  ]).nullable(),
}).strict()

export const ManagedAppDetailSchema = ManagedAppSchema.extend({
  source: ManagedAppSourceSchema,
})

export const ManagedAppCreateSchema = z.object({
  requestId: z.uuid(),
  source: ManagedAppSourceSchema,
}).strict()

export const ManagedAppGenerationClaimSchema = z.object({
  requestId: z.uuid(),
}).strict()

export const ManagedAppDeploySchema = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()

export const ManagedAppPromptSchema = z.object({
  requestId: z.uuid(),
  environmentId: z.uuid(),
  prompt: z.string().trim().min(10).max(8000),
}).strict()

export const ManagedAppsWorkerInfoSchema = z.object({
  environmentId: z.uuid(),
  environmentName: z.string().min(1).max(160),
  cliVersion: z.literal(MANAGED_APPS_CLI_VERSION),
  signedIn: z.boolean(),
}).strict()

export type ManagedAppSource = z.infer<typeof ManagedAppSourceSchema>
export type ManagedAppScope = z.infer<typeof ManagedAppScopeSchema>
export type ManagedApp = z.infer<typeof ManagedAppSchema>
export type ManagedAppDetail = z.infer<typeof ManagedAppDetailSchema>
export type ManagedAppsWorkerInfo = z.infer<typeof ManagedAppsWorkerInfoSchema>

export const ManagedAppsSetupStateSchema = z.enum(['not_configured', 'incomplete', 'invalid', 'configured'])
export type ManagedAppsSetupState = z.infer<typeof ManagedAppsSetupStateSchema>

// Setting names are operator-facing and returned only to portal administrators.
export const ManagedAppsSetupAreaSchema = z.object({
  state: ManagedAppsSetupStateSchema,
  missing: z.array(z.string().max(64)).max(16).optional(),
  invalid: z.array(z.string().max(64)).max(16).optional(),
})
export const ManagedAppsSetupSchema = z.object({
  worker: ManagedAppsSetupAreaSchema,
  generation: ManagedAppsSetupAreaSchema,
  canViewSettingNames: z.boolean(),
})
export type ManagedAppsSetup = z.infer<typeof ManagedAppsSetupSchema>

export interface ManagedAppsConfiguration {
  configured: boolean
  generationConfigured: boolean
  worker: ManagedAppsWorkerInfo | null
  setup?: ManagedAppsSetup
}

export function validateManagedAppLaunchUrl(value: string, playerOrigin: string): string {
  const origin = new URL(playerOrigin)
  const url = new URL(value)
  if (origin.protocol !== 'https:' || origin.origin !== playerOrigin
    || url.origin !== origin.origin || url.username || url.password
    || url.hash || url.search || url.pathname === '/') {
    throw new Error('Invalid Managed Apps launch URL')
  }
  return url.href
}
