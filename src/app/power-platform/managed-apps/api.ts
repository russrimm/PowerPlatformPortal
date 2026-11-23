import { z } from 'zod'
import {
  ManagedAppDetailSchema, ManagedAppSchema, ManagedAppsSetupSchema, ManagedAppsWorkerInfoSchema,
  type ManagedApp, type ManagedAppsConfiguration,
} from '@/lib/managed-apps/contracts'

export const configurationSchema = z.object({
  configured: z.boolean(),
  generationConfigured: z.boolean(),
  worker: ManagedAppsWorkerInfoSchema.nullable(),
  setup: ManagedAppsSetupSchema.optional(),
})
export const catalogSchema = z.object({ apps: z.array(ManagedAppSchema) })
export const detailSchema = ManagedAppDetailSchema.extend({ auditWarning: z.boolean().optional() })
export const appSchema = ManagedAppSchema.extend({ auditWarning: z.boolean().optional() })

export class ManagedAppsRequestError extends Error {
  constructor(readonly status: number, readonly code: string, readonly generationClaimed = false) {
    super('Managed Apps request failed')
  }
}

export type WorkerStatusKey =
  | 'checking' | 'not_configured' | 'incomplete' | 'invalid' | 'unreachable' | 'unauthorized'
  | 'reconnect' | 'ready' | 'unknown'

export const workerStatusLabels: Record<WorkerStatusKey, string> = {
  checking: 'Checking', not_configured: 'Not configured', incomplete: 'Setup incomplete',
  invalid: 'Invalid configuration', unreachable: 'Configured, worker unreachable',
  unauthorized: 'Configured, access not authorized', reconnect: 'Reconnection required',
  ready: 'Ready', unknown: 'Status unavailable',
}

const unauthorizedCodes = ['wrong_tenant', 'worker_not_enrolled_for_user', 'worker_access_denied']
const unreachableCodes = ['worker_unavailable', 'invalid_worker_response', 'worker_scope_mismatch']

export function classifyOverviewFailure(failure: { status: number; code: string }): WorkerStatusKey {
  if (unauthorizedCodes.includes(failure.code) || failure.status === 401 || failure.status === 403) return 'unauthorized'
  if (unreachableCodes.includes(failure.code) || failure.status === 502) return 'unreachable'
  return 'unknown'
}

export function workerStatus(
  config: ManagedAppsConfiguration | null, failure: { status: number; code: string } | null,
): WorkerStatusKey {
  if (failure) return classifyOverviewFailure(failure)
  if (!config) return 'checking'
  if (!config.configured) {
    const state = config.setup?.worker.state
    return state === 'incomplete' || state === 'invalid' ? state : 'not_configured'
  }
  return config.worker?.signedIn ? 'ready' : 'reconnect'
}

export async function request<T>(
  url: string, schema: z.ZodType<T>, options: RequestInit = {},
): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...options })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = z.object({
      error: z.string().optional(), code: z.string().optional(), generationClaimed: z.boolean().optional(),
    }).safeParse(body)
    throw new ManagedAppsRequestError(response.status,
      error.success ? error.data.code ?? error.data.error ?? '' : '',
      response.headers.get('X-Managed-Apps-Generation-Claimed') === '1'
        || (error.success && (error.data.generationClaimed === true || error.data.code === 'generation_already_started')))
  }
  return schema.parse(body)
}

export function errorNotice(error: unknown, fallback: string): string {
  if (error instanceof ManagedAppsRequestError) {
    if (error.code === 'cli_signin_required' || error.code === 'cli_identity_mismatch') {
      return 'The worker needs reconnection by its enrolled operator. Reconnect the worker CLI account; signing out of the portal will not fix this.'
    }
    const notices: Record<string, string> = {
      worker_not_configured: 'Worker setup is incomplete. An operator must configure and enroll the worker before this integration can be used.',
      wrong_tenant: 'This worker only supports its enrolled home tenant. Switch back to that tenant and reload the builder.',
      worker_not_enrolled_for_user: 'This account is not the enrolled worker owner. Portal administration permissions do not grant access to another owner’s worker.',
      environment_changed: 'The configured environment changed. Refresh the configuration and review the app target before continuing.',
      generation_incomplete: 'The model did not return complete source. Check the saved request; a claimed request cannot repeat paid generation.',
      generation_invalid_source: 'The generated source did not meet the standalone-app requirements. Check the saved request; a claimed request cannot repeat paid generation.',
      generation_already_started: 'Generation already started for this request. Check its saved result; this request ID cannot start another paid generation.',
      generation_rejected: 'The model service rejected generation. Check the configured model deployment and your delegated inference access. This is not a worker enrollment error.',
      generation_throttled: 'The model service throttled generation. Check the saved request before starting another generation.',
      generation_not_configured: 'An operator must configure the generation endpoint and model before generating an app.',
      invalid_generation_configuration: 'The configured generation endpoint or model is invalid. Ask the operator to correct the generation settings.',
      reconciliation_required: 'The prior operation needs operator reconciliation. Refresh its status; do not repeat a possibly completed deployment.',
      reviewed_source_changed: 'The source revision changed after review. Reload the source and explicitly review the current revision before deploying.',
      worker_conflict: 'The worker cannot accept this operation in its current state. Refresh the app status before taking another action.',
      worker_unavailable: 'The worker could not be reached. This does not confirm whether a submitted operation completed. Retry status reconciliation before another write.',
      worker_access_denied: 'The worker refused this portal request. An operator must verify the shared worker secret and enrollment on both sides.',
      worker_scope_mismatch: 'The worker reports a different environment than the portal configuration. An operator must align the configured portal environment with the enrolled worker.',
      invalid_worker_response: 'The worker returned an unexpected response. An operator must verify the worker version and its reverse proxy.',
      invalid_worker_configuration: 'The portal worker settings are invalid. A portal administrator must correct them.',
    }
    if (Object.hasOwn(notices, error.code)) return notices[error.code]
    if (error.status === 401) return 'Your portal session needs authentication. Complete sign-in, then retry.'
    if (error.status === 403) return 'Access denied. This worker is restricted to its enrolled home-tenant owner.'
    if (error.status === 409) return 'The request conflicts with the current worker or app state. Refresh and review before continuing.'
  }
  return fallback
}

export function isActive(status: string): boolean {
  return ['building', 'creating', 'deploying'].includes(status)
}

export function canSubmitDeployment(app: ManagedApp): boolean {
  return app.appId === null && (app.status === 'ready' || (app.status === 'failed'
    && ['build_failed', 'cli_signin_required', 'cli_identity_mismatch'].some(code => code === app.failureCode)))
}
