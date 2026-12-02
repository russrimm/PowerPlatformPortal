/**
 * Shared types for Setup verification.
 *
 * Safe for client and server code. Everything a run reports is drawn from the
 * closed vocabularies below: a status, a reason code, a coverage level, and
 * facts whose labels and values come from fixed lists. A report never carries
 * upstream error text, tokens, tenant or object IDs, user names, host names or
 * configuration values, so it can be shown and copied without redaction.
 */

import type { StorageReason } from '@/lib/storageHealth/types'

export const PROBE_STATUSES = [
  'passed',
  'needs_consent',
  'needs_mfa',
  'needs_role',
  'unavailable',
  'not_configured',
  'not_run',
] as const
export type ProbeStatus = (typeof PROBE_STATUSES)[number]

/** Short, safe explanation codes. `REASON_TEXT` in `reasons.ts` holds the wording. */
export const PROBE_REASONS = [
  'ok',
  'ok_sampled',
  'ok_scopes_partial',
  'ok_token_only',
  'ok_readiness',
  'ok_role_unverified',
  'ok_config_only',
  'ok_degraded',
  'consent_required',
  'interaction_required',
  'session_expired',
  'token_failed',
  'provider_denied',
  'provider_unauthorized',
  'admin_role_missing',
  'tenant_unsupported',
  'tenant_not_bound',
  'tenant_mismatch',
  'throttled',
  'service_error',
  'timeout',
  'network_error',
  'unexpected_response',
  'not_configured',
  'misconfigured',
  'storage_backend',
  'dependency_unavailable',
  'no_target',
  'run_deadline',
  'manual_only',
] as const
export type ProbeReason = (typeof PROBE_REASONS)[number]

/**
 * - core: sign-in and the Microsoft services every page depends on.
 * - feature: a service one feature area needs.
 * - optional: a service the portal works without.
 */
export const PROBE_REQUIREMENTS = ['core', 'feature', 'optional'] as const
export type ProbeRequirement = (typeof PROBE_REQUIREMENTS)[number]

/** `partial` means the check passed but did not cover everything the feature needs. */
export type ProbeCoverage = 'complete' | 'partial'

export const RISK_CLASSES = ['read-only', 'async-job', 'write'] as const
export type RiskClass = (typeof RISK_CLASSES)[number]

export const FACT_VALUES = [
  'granted',
  'not granted',
  'present',
  'missing',
  'yes',
  'no',
  'unknown',
  'at least one',
  'none',
] as const
export type FactValue = (typeof FACT_VALUES)[number]

/** A non-sensitive observation. The label is a fixed name (a scope, a setting or a check), never a value. */
export interface ProbeFact {
  label: string
  value: FactValue
}

export interface ProbeResult {
  id: string
  area: string
  label: string
  requirement: ProbeRequirement
  /** False for a manual-only step that this page lists but never runs. */
  automated: boolean
  status: ProbeStatus
  reason: ProbeReason
  coverage: ProbeCoverage
  /** Time the probe took, or null when nothing was attempted. */
  latencyMs: number | null
  facts: ProbeFact[]
  /** Set only for storage results, from the closed storage-health vocabulary. */
  storageReason?: StorageReason
}

export type OverallResult = 'blocked' | 'attention' | 'incomplete' | 'passed'

export interface ReportSummary {
  automated: number
  passed: number
  passedPartial: number
  needsConsent: number
  needsMfa: number
  needsRole: number
  unavailable: number
  notConfigured: number
  notRun: number
  manual: number
  overall: OverallResult
}

export interface SetupVerificationReport {
  version: 1
  startedAt: string
  finishedAt: string
  durationMs: number
  summary: ReportSummary
  probes: ProbeResult[]
  /** Fixed notes about what a run cannot prove. */
  limits: string[]
}

export interface SetupVerificationCatalogEntry {
  id: string
  area: string
  label: string
  requirement: ProbeRequirement
  automated: boolean
  risk: RiskClass
}

export interface SetupVerificationCatalog {
  version: 1
  probes: SetupVerificationCatalogEntry[]
  limits: string[]
}
