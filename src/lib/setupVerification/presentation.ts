/**
 * Turns a probe result into what the page shows: a label, a tone, one fixed
 * sentence, and, when something needs action, the shared access state from the
 * permissions work (cause, who can fix it, next action).
 *
 * Client-safe. Built only from fixed wording and the vetted inputs the shared
 * mapper accepts, so it is safe to show and to copy.
 */

import { accessStateForCause, type AccessCause, type AccessFixer, type AccessState } from '@/lib/accessState'
import { REASON_TEXT as STORAGE_REASON_TEXT } from '@/lib/storageHealth/reasons'
import { PROBE_BY_ID, RESOURCES, SCOPE_EXPECTATIONS, type ResourceId } from './catalog'
import { OWN_GUIDANCE, PARTIAL_LABEL, REASON_CAUSE, REASON_TEXT, STATUS_LABEL } from './reasons'
import type { ProbeResult } from './types'

export type ResultTone = 'success' | 'warning' | 'danger' | 'info'

export interface ResultDescription {
  statusLabel: string
  tone: ResultTone
  /** One fixed sentence for the row. */
  detail: string
  /** A closed-vocabulary storage sentence, only for storage results. */
  storageNote?: string
  /** The shared explanation, when the cause is one the permissions work already names. */
  access: AccessState | null
  /** Guidance for reasons the shared states do not cover. */
  own: { fixerLabel: string; nextStep: string } | null
}

const FIXER_LABELS: Record<AccessFixer, string> = {
  you: 'You',
  portal_admin: 'Your portal administrator',
  entra_admin: 'Your Entra administrator',
  environment_admin: 'An administrator of this environment',
  operator: 'Your portal operator',
}

/** Audiences the shared mapper lists without a scope name; the missing scope is added so the message says what to approve. */
const AUDIENCES_WITHOUT_SCOPES: ReadonlySet<ResourceId> = new Set(['graph', 'powerPlatformApi', 'logAnalytics', 'cognitiveServices'])

function requiredScopesFor(result: ProbeResult): string[] | undefined {
  const resource = PROBE_BY_ID[result.id]?.resource
  if (!resource) return undefined
  const scopes: string[] = [RESOURCES[resource].audience]
  if (AUDIENCES_WITHOUT_SCOPES.has(resource)) {
    const required = SCOPE_EXPECTATIONS[resource]?.required ?? []
    for (const fact of result.facts) {
      if (fact.value === 'not granted' && required.includes(fact.label)) scopes.push(fact.label)
    }
  }
  return scopes
}

export function resultTone(result: ProbeResult): ResultTone {
  switch (result.status) {
    case 'passed':
      return result.coverage === 'partial' ? 'warning' : 'success'
    case 'unavailable':
      return 'danger'
    case 'needs_consent':
    case 'needs_mfa':
    case 'needs_role':
      return 'warning'
    case 'not_configured':
    case 'not_run':
      return 'info'
  }
}

export function statusLabelFor(result: ProbeResult): string {
  return result.status === 'passed' && result.coverage === 'partial' ? PARTIAL_LABEL : STATUS_LABEL[result.status]
}

export function describeResult(result: ProbeResult): ResultDescription {
  const detail = REASON_TEXT[result.reason]
  const storageNote = result.storageReason ? STORAGE_REASON_TEXT[result.storageReason] : undefined
  const base = { statusLabel: statusLabelFor(result), tone: resultTone(result), detail, storageNote }

  if (result.status === 'passed' || result.status === 'not_run') return { ...base, access: null, own: null }

  const own = OWN_GUIDANCE[result.reason]
  if (own) return { ...base, access: null, own: { fixerLabel: FIXER_LABELS[own.fixer], nextStep: own.nextStep } }

  let cause: AccessCause | null = REASON_CAUSE[result.reason]
  if (cause === 'storage_unavailable' && result.status === 'not_configured') cause = 'not_configured'
  if (!cause) return { ...base, access: null, own: null }

  const subject = PROBE_BY_ID[result.id]?.subject ?? 'this check'
  const access = accessStateForCause(
    {
      cause,
      requiredScopes: cause === 'consent_required' ? requiredScopesFor(result) : undefined,
      storageReason: result.storageReason,
    },
    { subject, canRetry: true },
  )
  return { ...base, access, own: null }
}
