import 'server-only'

import type { Session } from 'next-auth'

import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { readCachedValue, scopeCacheKey, writeCachedValue } from '@/lib/cache'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerAutomateDelegatedToken } from '@/lib/ppToken'
import { mapWithConcurrency } from '@/lib/power-platform/drift/collectors/shared'

import { CONSENT_DETAIL, withConsentDetailOnError } from './consent.server'
import { createBudget, createFailureLog, requestJson, type JsonResult } from './http.server'
import { loadEnvironments, TelemetryRequestError } from './service.server'
import {
  MAX_FLOW_NAME_LOOKUPS,
  type FlowNameEntry,
  type FlowNameStatus,
  type FlowNamesPayload,
} from './types'
import { isGuid, normalizeEnvironmentId, truncateLabel } from './validation'

/**
 * Cloud flow names for the flow IDs a drilldown shows. Telemetry keys a flow by
 * ID, so this asks Power Automate (the same flow service and delegated token the
 * Flows pages use) for each ID's display name.
 *
 * It is best effort by design: the telemetry never waits on it, every failure
 * becomes a per-flow status the page can explain, and nothing here throws for
 * an ordinary upstream problem. Only a missing or expired sign-in is rethrown,
 * so the page recovers the session the same way it does for the telemetry.
 */

const FLOW_BASE = 'https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple'
const API_VERSION = '2016-11-01'

export const FLOW_LOOKUP_CONCURRENCY = 4
export const FLOW_LOOKUP_TIMEOUT_MS = 10_000
/** Total time one request may spend on lookups; flows still waiting are reported as timed out. */
export const FLOW_LOOKUP_BUDGET_MS = 25_000
/** A single flow read returns its whole definition (observed up to about 2 MB), so the cap sits well above that. */
const FLOW_RESPONSE_LIMIT_BYTES = 8 * 1024 * 1024
const CACHE_TTL_SECONDS = 5 * 60
const CACHE_KEY = 'power-platform:environment-telemetry:flow-name'

interface Outcome {
  name: string | null
  status: FlowNameStatus
}

interface FlowBody {
  properties?: { displayName?: unknown }
}

/** Only answers that stay true for a few minutes are cached; a timeout or outage must be retried. */
function isDefinitive(outcome: Outcome): boolean {
  return outcome.status === 'ok' || outcome.status === 'no_access' || outcome.status === 'not_found'
}

function failureOutcome(result: Extract<JsonResult<unknown>, { ok: false }>): Outcome {
  if (result.failure === 'timeout') return { name: null, status: 'timeout' }
  if (result.failure) return { name: null, status: 'unavailable' }
  switch (result.status) {
    case 401: return { name: null, status: 'rejected' }
    case 403: return { name: null, status: 'no_access' }
    case 404: return { name: null, status: 'not_found' }
    case 429: return { name: null, status: 'throttled' }
    default: return { name: null, status: 'unavailable' }
  }
}

function nameOutcome(flow: FlowBody | undefined): Outcome {
  const raw = flow?.properties?.displayName
  const name = typeof raw === 'string' ? truncateLabel(raw, 120) : ''
  return name ? { name, status: 'ok' } : { name: null, status: 'unavailable' }
}

interface LookupState {
  token: string
  environmentId: string
  /** Set once the admin endpoint refuses this account, so later flows go straight to the user endpoint. */
  adminDenied: boolean
  failures: ReturnType<typeof createFailureLog>
}

async function lookupFlow(flowId: string, state: LookupState): Promise<Outcome> {
  const headers = { Authorization: `Bearer ${state.token}`, Accept: 'application/json' }
  const environment = encodeURIComponent(state.environmentId)
  const base = { headers, timeoutMs: FLOW_LOOKUP_TIMEOUT_MS, maxBytes: FLOW_RESPONSE_LIMIT_BYTES }

  // Administrators can read any flow in the environment; everyone else falls back to flows they own or share.
  if (!state.adminDenied) {
    const admin = await requestJson<FlowBody>({
      ...base,
      url: `${FLOW_BASE}/scopes/admin/environments/${environment}/flows/${encodeURIComponent(flowId)}?api-version=${API_VERSION}`,
    })
    if (admin.ok) return nameOutcome(admin.data)
    state.failures.record(admin)
    if (admin.status !== 403) return failureOutcome(admin)
    state.adminDenied = true
  }

  // The user endpoint honors $filter, which keeps the response to a summary instead of the whole definition.
  const filter = encodeURIComponent(`name eq '${flowId}'`)
  const user = await requestJson<{ value?: Array<FlowBody & { name?: unknown }> }>({
    ...base,
    url: `${FLOW_BASE}/environments/${environment}/flows?api-version=${API_VERSION}&$filter=${filter}`,
  })
  if (!user.ok) {
    state.failures.record(user)
    return failureOutcome(user)
  }
  const match = (user.data?.value ?? []).find((flow) => typeof flow.name === 'string' && flow.name.toLowerCase() === flowId)
  // This account is not an administrator here, so an empty list cannot tell a deleted flow from one it cannot see.
  return match ? nameOutcome(match) : { name: null, status: 'no_access' }
}

async function acquireFlowToken(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  if (!accessToken && !idToken && !refreshToken) throw new DelegatedAuthRequiredError('no_user_token')
  return getPowerAutomateDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken })
}

export interface FlowNameOptions {
  budgetMs?: number
  concurrency?: number
}

function cacheKey(session: Session | null, environmentId: string, flowId: string): string {
  return scopeCacheKey(CACHE_KEY, session, { environmentId: normalizeEnvironmentId(environmentId), flowId })
}

/** Resolves flow IDs to display names with the signed-in user's delegated token. */
export async function resolveFlowNames(
  session: Session | null,
  environmentId: string,
  flowIds: readonly string[],
  options: FlowNameOptions = {},
): Promise<FlowNamesPayload> {
  const ids = [...new Set(flowIds.filter(isGuid).map((id) => id.toLowerCase()))].slice(0, MAX_FLOW_NAME_LOOKUPS)
  const outcomes = new Map<string, Outcome>()
  const generatedAt = new Date().toISOString()
  let status: FlowNamesPayload['status'] = 'ok'
  let note: string | null = null

  const cachedOutcomes = await Promise.all(ids.map((id) => readCachedValue<Outcome>(cacheKey(session, environmentId, id))))
  ids.forEach((id, index) => {
    const hit = cachedOutcomes[index]
    if (hit && typeof hit.status === 'string') outcomes.set(id, hit)
  })
  const pending = ids.filter((id) => !outcomes.has(id))

  if (pending.length) {
    let token: string | null = null
    try {
      token = await acquireFlowToken()
    } catch (error) {
      const decorated = withConsentDetailOnError('flows', error)
      if (isDelegatedAuthRequiredError(decorated) && decorated.consentRequired) {
        status = 'consent_required'
        note = decorated.clientDetail ?? CONSENT_DETAIL.flows
        for (const id of pending) outcomes.set(id, { name: null, status: 'consent_required' })
      } else if (isDelegatedAuthRequiredError(decorated)) {
        // A missing or expired session: let the route answer 401 so the page recovers it.
        throw decorated
      } else {
        console.warn('[env-telemetry] flow names: Power Automate token unavailable')
        status = 'unavailable'
        note = 'A Power Automate token could not be acquired for your account, so flow names are not shown.'
        for (const id of pending) outcomes.set(id, { name: null, status: 'unavailable' })
      }
    }

    if (token) {
      const budget = createBudget(options.budgetMs ?? FLOW_LOOKUP_BUDGET_MS)
      const state: LookupState = { token, environmentId, adminDenied: false, failures: createFailureLog('[env-telemetry] flow name lookup failed') }
      const results = await mapWithConcurrency(pending, options.concurrency ?? FLOW_LOOKUP_CONCURRENCY, async (id) =>
        budget.expired() ? ({ name: null, status: 'timeout' } satisfies Outcome) : lookupFlow(id, state),
      )
      state.failures.flush()
      await Promise.all(pending.map(async (id, index) => {
        outcomes.set(id, results[index])
        if (isDefinitive(results[index])) await writeCachedValue(cacheKey(session, environmentId, id), results[index], CACHE_TTL_SECONDS)
      }))
    }
  }

  const entries: FlowNameEntry[] = ids.map((flowId) => ({ flowId, ...(outcomes.get(flowId) ?? { name: null, status: 'unavailable' as const }) }))
  if (status === 'ok') {
    if (entries.some((entry) => entry.status === 'rejected')) {
      note = 'Power Automate did not accept your sign-in (HTTP 401), so some flow names are not shown. Sign out and back in to the portal, then retry.'
    } else if (entries.some((entry) => ['timeout', 'throttled', 'unavailable'].includes(entry.status))) {
      note = 'Some flow names could not be read right now. Try again shortly.'
    }
  }
  return { generatedAt, environmentId, status, note, confidence: 'undocumented', entries }
}

/** Looks the environment up among the ones the user can list, then resolves its flow names. */
export async function buildFlowNames(
  session: Session | null,
  input: { environmentId: string; flowIds: readonly string[] },
  options?: FlowNameOptions,
): Promise<FlowNamesPayload> {
  const environments = await loadEnvironments(session)
  const wanted = normalizeEnvironmentId(input.environmentId)
  const env = environments.find((candidate) => normalizeEnvironmentId(candidate.environmentId) === wanted)
  if (!env) throw new TelemetryRequestError(404, 'Environment not found.')
  return resolveFlowNames(session, env.environmentId, input.flowIds, options)
}
