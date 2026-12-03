import { z } from 'zod'
import { dataverseUrlSchema, GUID_RE } from '@/lib/validators'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { ModernAgentRequestSchema } from '@/lib/schemas/modern-agent-request'

/**
 * Wire contracts for the "Create automatically" option of the modern agent
 * request flow. Client and server both import this file, so it holds no
 * server-only code.
 */

export const ValidateBodySchema = z.object({ request: ModernAgentRequestSchema }).strict()

export const CreateBodySchema = z.object({
  request: ModernAgentRequestSchema,
  /** Fingerprint returned by the check the person reviewed. A different request cannot be created with it. */
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  confirm: z.literal(true),
}).strict()

export const OperationSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  environmentId: PowerPlatformEnvironmentIdSchema,
  asyncOperationId: z.string().regex(GUID_RE),
  importJobId: z.string().regex(GUID_RE),
  schemaName: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{1,99}$/),
}).strict()
export type ModernAgentOperation = z.infer<typeof OperationSchema>

export const StatusBodySchema = z.object({ operation: OperationSchema }).strict()

export type CheckStatus = 'pass' | 'warn' | 'block'
export type ModernAgentCheckId =
  | 'access' | 'roles' | 'copilot_studio' | 'publisher' | 'agent_schema' | 'agent_name'
  | 'solution_name' | 'component_names' | 'solution_layer'

export interface ModernAgentCheck {
  id: ModernAgentCheckId
  status: CheckStatus
  title: string
  detail: string
}

export interface ValidateResponse {
  ok: boolean
  fingerprint: string
  checks: ModernAgentCheck[]
  /** Prefix of the environment's default publisher, so a derived prefix can be replaced with the real one. */
  defaultPublisherPrefix: string | null
}

export interface CreateStartedResponse {
  state: 'running'
  operation: ModernAgentOperation
  retryAfterSeconds: number
  /** True when the audit record of the outcome could not be saved; the import itself continues. */
  auditWarning?: boolean
}

export type ImportStatusResponse =
  | { state: 'running'; retryAfterSeconds: number; progress: number | null }
  | { state: 'succeeded'; agent: { botId: string; schemaName: string; studioUrl: string; readerPolicyApplied: boolean; published: boolean } }
  | { state: 'failed'; reason: 'import_failed' | 'canceled' | 'agent_not_found'; message: string }

export const POLL_MIN_SECONDS = 3
export const POLL_MAX_SECONDS = 30
export const POLL_DEFAULT_SECONDS = 5
/** The client stops polling after this long and tells the person where to look. */
export const POLL_GIVE_UP_MS = 15 * 60 * 1000

export const MODERN_AGENT_API = {
  validate: '/api/power-platform/copilot-studio/modern-agent/validate',
  create: '/api/power-platform/copilot-studio/modern-agent/create',
  status: '/api/power-platform/copilot-studio/modern-agent/status',
  draft: '/api/power-platform/copilot-studio/modern-agent/draft',
} as const

/** Plain-language text for each failure code the routes return. None of it echoes upstream content. */
export const MODERN_AGENT_MESSAGES = {
  create_in_progress: 'An agent creation is already running for your account in this tenant. Wait for it to finish, then try again.',
  review_changed: 'The request changed after it was checked. Run the checks again and confirm the new review.',
  checks_failed: 'The environment checks found a problem, so nothing was created.',
  audit_unavailable: 'Audit logging is unavailable, so nothing was created. Ask your portal administrator to restore audit storage.',
  dataverse_role_required: 'Dataverse did not allow this action. Confirm your account can create agents and import solutions in this environment, for example with the System Customizer role. Nothing was created.',
  throttled: 'Dataverse asked the portal to slow down. Wait a moment, then try again.',
  timeout: 'Dataverse did not answer in time. Check the environment in Copilot Studio before trying again.',
  unavailable: 'Dataverse is unavailable right now. Try again in a few minutes.',
  not_found: 'Copilot Studio is not available in this environment, or it could not be found. Open the environment in Copilot Studio once, then try again.',
  job_not_found: 'The import job could not be found. Look for the solution named in the review under Solutions in the environment.',
  import_rejected: 'Dataverse rejected the agent package. Nothing was created. Download the workspace instead, or ask an administrator to review the environment.',
  import_unconfirmed: 'The import could not be confirmed. Look for the solution named in the review under Solutions in the environment before trying again.',
  secondary_tenant: 'Creating agents is available only in your signed-in tenant. Switch to that tenant, or download the workspace instead.',
  rate_limited: 'Too many requests. Wait a moment, then try again.',
  invalid_request: 'The request was not valid. Review the details and try again.',
  failed: 'The agent could not be created. Nothing was changed that the portal could confirm.',
} as const
export type ModernAgentFailureCode = keyof typeof MODERN_AGENT_MESSAGES
