import 'server-only'

import {
  PowerPlatformLicensingError,
  getCurrencyAllocation,
} from '@/lib/power-platform/copilotCreditAllocations'

import type { DriftFact, DriftSignalResult } from '../types'
import {
  FANOUT_CONCURRENCY,
  MAX_ENVIRONMENT_FANOUT,
  mapWithConcurrency,
  unavailable,
  type CollectorContext,
  type EnvironmentSummary,
} from './shared'

/**
 * Copilot credit allocation and enforcement-rule drift, per environment.
 *
 * Reads through {@link getCurrencyAllocation}, the shared provider's v1
 * currency read (`GET /licensing/allocationsByEnvironment/{id}`). That is the
 * only documented source of enforcement-rule state — `allocationsV2` does not
 * return it — and it carries the allocated quantity in the same call.
 *
 * There is no documented call that lists allocations for every environment, so
 * this fans out over the environment inventory.
 *
 * Reference: https://learn.microsoft.com/en-us/power-platform/admin/programmability-tutorial-manage-copilot-credit-allocations
 */

interface EnvironmentOutcome {
  environmentId: string
  displayName: string
  environmentSku: string | null
  allocated: number | null
  rules: {
    alert: boolean
    tenantPool: boolean
    payGo: boolean
    deny: boolean
    throttle: boolean
  } | null
  /** Upstream status when the read failed, else null. `-1` when unknown. */
  failureStatus: number | null
}

export async function collectAllocations(
  context: CollectorContext
): Promise<DriftSignalResult> {
  const startedAt = Date.now()

  if (context.environments.length === 0) {
    return unavailable(
      'allocations',
      'No environments were resolved, so allocations could not be read.',
      startedAt
    )
  }

  const targets = context.environments.slice(0, MAX_ENVIRONMENT_FANOUT)
  const truncated = context.environments.length > targets.length

  const results = await mapWithConcurrency<EnvironmentSummary, EnvironmentOutcome>(
    targets,
    FANOUT_CONCURRENCY,
    async (env) => {
      try {
        const allocation = await getCurrencyAllocation(env.environmentId)
        return {
          environmentId: env.environmentId,
          displayName: env.displayName,
          environmentSku: env.environmentSku,
          allocated: allocation.allocated,
          rules: allocation.enforcementRules,
          failureStatus: null,
        }
      } catch (error) {
        const status = error instanceof PowerPlatformLicensingError ? error.status : null
        console.warn(
          `[pp-drift:allocations] read failed for environment (HTTP ${status ?? 'unknown'})`
        )
        return {
          environmentId: env.environmentId,
          displayName: env.displayName,
          environmentSku: env.environmentSku,
          allocated: null,
          rules: null,
          failureStatus: status ?? -1,
        }
      }
    }
  )

  const facts: DriftFact[] = []
  let failures = 0
  let notFound = 0

  for (const outcome of results) {
    if (outcome.failureStatus !== null) {
      // 404 means the environment has no Copilot Studio entitlement, which is a
      // legitimate state rather than a collection failure.
      if (outcome.failureStatus === 404) notFound += 1
      else failures += 1
      continue
    }

    // No MCSMessages currency row at all — nothing has ever been allocated.
    if (outcome.allocated === null && outcome.rules === null) {
      notFound += 1
      continue
    }

    facts.push({
      key: outcome.environmentId,
      label: outcome.displayName,
      attributes: {
        allocated: outcome.allocated ?? 0,
        // Null rules mean the upstream row carried no enforcement array. Keep
        // that distinct from "every rule is off" so the diff cannot invent a
        // guardrail change out of missing data.
        alert: outcome.rules ? outcome.rules.alert : null,
        tenantPool: outcome.rules ? outcome.rules.tenantPool : null,
        payGo: outcome.rules ? outcome.rules.payGo : null,
        deny: outcome.rules ? outcome.rules.deny : null,
        throttle: outcome.rules ? outcome.rules.throttle : null,
      },
      context: {
        environmentId: outcome.environmentId,
        environmentSku: outcome.environmentSku,
      },
    })
  }

  // Producing an empty-but-healthy result would render as "no drift" forever
  // while the signal is actually blind, so an all-failure or all-missing sweep
  // is reported as unavailable instead.
  if (facts.length === 0) {
    return unavailable(
      'allocations',
      failures > 0
        ? 'The allocation API did not return a result for any environment.'
        : 'No environment has a Copilot credit allocation to track.',
      startedAt
    )
  }

  const notes: string[] = []
  if (truncated) {
    notes.push(
      `Showing the first ${targets.length} of ${context.environments.length} environments.`
    )
  }
  if (failures > 0) notes.push(`${failures} environment(s) could not be read.`)
  if (notFound > 0) notes.push(`${notFound} environment(s) have no allocation set.`)

  return {
    signal: 'allocations',
    status: 'ok',
    facts,
    note: notes.length > 0 ? notes.join(' ') : undefined,
    durationMs: Date.now() - startedAt,
  }
}
