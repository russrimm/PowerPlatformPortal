/**
 * Fixed wording for Setup verification. A result carries only a status and a
 * reason code; this file turns them into text. Nothing here interpolates a
 * value from Microsoft, the session or the configuration.
 */

import type { AccessCause, AccessFixer } from '@/lib/accessState'
import type { ProbeReason, ProbeStatus } from './types'

export const STATUS_LABEL: Record<ProbeStatus, string> = {
  passed: 'Passed',
  needs_consent: 'Needs consent',
  needs_mfa: 'Needs MFA',
  needs_role: 'Needs role',
  unavailable: 'Unavailable',
  not_configured: 'Not configured',
  not_run: 'Not run',
}

export const REASON_TEXT: Record<ProbeReason, string> = {
  ok: 'The read-only check succeeded.',
  ok_sampled: 'The read-only check succeeded for one sampled environment. Other environments depend on your roles there.',
  ok_scopes_partial: 'The read-only check succeeded, but some recommended permissions are not granted. Features that need them will fail.',
  ok_token_only: 'A token was issued. No call was made, so access to data is not checked.',
  ok_readiness: 'The token and an administrator role are in place. Submitting, polling and downloading a report are manual steps.',
  ok_role_unverified: 'A token was issued, but it does not list directory roles, so the administrator role could not be confirmed.',
  ok_config_only: 'The settings are present. Whether they work is not tested here.',
  ok_degraded: 'It works, with the caveat in the note below.',
  consent_required: 'An Entra administrator has not approved this portal for the service. Signing in again does not fix this.',
  interaction_required: 'Microsoft needs an extra sign-in step, such as multifactor authentication or a Conditional Access check.',
  session_expired: 'Your portal session ended, or its stored sign-in can no longer be used.',
  token_failed: 'A token could not be issued, for a reason the portal does not classify.',
  provider_denied: 'The service refused this account (HTTP 403). A 403 alone does not prove that consent is missing.',
  provider_unauthorized: 'The service rejected the token (HTTP 401).',
  admin_role_missing: 'The token does not carry an administrator role that the report API requires.',
  tenant_unsupported: 'A different tenant is selected. Delegated checks use only the organization you signed in to, so they are not run for it.',
  tenant_not_bound: 'The session has no verified organization.',
  tenant_mismatch: 'The token was issued for a different organization than the one you signed in to.',
  throttled: 'The service is throttling requests (HTTP 429).',
  service_error: 'The service reported an error (HTTP 5xx).',
  timeout: 'The service did not answer in time.',
  network_error: 'The service could not be reached.',
  unexpected_response: 'The service returned a response this check does not expect.',
  not_configured: 'No setting selects this feature.',
  misconfigured: 'The settings are incomplete or do not agree with each other.',
  storage_backend: 'Storage health reported a problem. The note below names the reason.',
  dependency_unavailable: 'A check this one depends on did not pass, so it was not run.',
  no_target: 'No environment with Dataverse was available to sample.',
  run_deadline: 'The run reached its time limit before this check started.',
  manual_only: 'A manual step. Follow the checklist section.',
}

/** The shared access-state cause for a reason, or null when the reason has its own guidance below. */
export const REASON_CAUSE: Record<ProbeReason, AccessCause | null> = {
  ok: null,
  ok_sampled: null,
  ok_scopes_partial: null,
  ok_token_only: null,
  ok_readiness: null,
  ok_role_unverified: null,
  ok_config_only: null,
  ok_degraded: null,
  consent_required: 'consent_required',
  interaction_required: 'interaction_required',
  session_expired: 'session_expired',
  token_failed: null,
  provider_denied: 'service_denied',
  provider_unauthorized: 'service_denied',
  admin_role_missing: 'service_denied',
  tenant_unsupported: null,
  tenant_not_bound: null,
  tenant_mismatch: null,
  throttled: 'service_unavailable',
  service_error: 'service_unavailable',
  timeout: 'service_unavailable',
  network_error: 'service_unavailable',
  unexpected_response: 'service_unavailable',
  not_configured: 'not_configured',
  misconfigured: 'not_configured',
  storage_backend: 'storage_unavailable',
  dependency_unavailable: null,
  no_target: null,
  run_deadline: null,
  manual_only: null,
}

export interface OwnGuidance {
  fixer: AccessFixer
  nextStep: string
}

/** Guidance for the reasons that the shared access states do not cover. */
export const OWN_GUIDANCE: Partial<Record<ProbeReason, OwnGuidance>> = {
  token_failed: {
    fixer: 'you',
    nextStep: 'Sign in again, then run the verification again. If it persists, a portal operator can read the server log, which carries the Microsoft error.',
  },
  tenant_unsupported: {
    fixer: 'you',
    nextStep: 'Switch the tenant selector back to the organization you signed in to, then run the verification again. Secondary tenants do not support delegated inventory.',
  },
  tenant_not_bound: {
    fixer: 'you',
    nextStep: 'Sign out and sign in again so the portal can bind the session to your verified organization.',
  },
  tenant_mismatch: {
    fixer: 'you',
    nextStep: 'Sign out, sign in with the intended account, and run the verification again.',
  },
  dependency_unavailable: {
    fixer: 'you',
    nextStep: 'Fix the check it depends on first (environment discovery), then run the verification again.',
  },
  no_target: {
    fixer: 'you',
    nextStep: 'Make sure environment discovery passes and at least one environment has Dataverse, then run the verification again.',
  },
  run_deadline: {
    fixer: 'you',
    nextStep: 'Run the verification again. Checks that passed are not affected.',
  },
}

/** What a passing check says in a pill when it covered only part of the feature. */
export const PARTIAL_LABEL = 'Passed, partial'
