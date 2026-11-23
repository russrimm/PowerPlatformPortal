import 'server-only'

import { getPowerPlatformTokenForUser } from '@/lib/graphClient'

import type { DriftFact, DriftSignalResult } from '../types'
import {
  FANOUT_CONCURRENCY,
  MAX_ENVIRONMENT_FANOUT,
  fetchJson,
  mapWithConcurrency,
  toBoolOrNull,
  toNumber,
  toStringOrNull,
  unavailable,
  type CollectorContext,
} from './shared'

/**
 * Per-agent credit threshold drift — the "Manage Agents" limits in the admin
 * center.
 *
 * Reads the MCSMessages entitlement resources for each environment. This is the
 * same resource collection the documented per-agent threshold write targets
 * (`.../entitlements/MCSMessages/resources/{resourceId}/threshold`), so the
 * limits shown here are exactly the ones an operator can change.
 */

const API_VERSION = '2024-10-01'
const LICENSING_BASE = 'https://api.powerplatform.com/licensing'

interface ThresholdShape {
  limit?: number
  notificationThreshold?: number
  notifyIfOverCapacity?: boolean
  stopIfOverCapacity?: boolean
  stopResource?: boolean
}

interface ResourceShape {
  resourceId?: string
  id?: string
  name?: string
  consumed?: number
  threshold?: ThresholdShape
  metadata?: {
    ResourceName?: string
    ProductName?: string
    FeatureName?: string
  }
}

/** The licensing API is inconsistent about how it wraps collections. */
function extractResources(payload: unknown): ResourceShape[] {
  if (!payload || typeof payload !== 'object') return []
  const body = payload as Record<string, unknown>
  for (const key of ['resources', 'value', 'items']) {
    const candidate = body[key]
    if (Array.isArray(candidate)) return candidate as ResourceShape[]
  }
  const nested = body.value
  if (nested && typeof nested === 'object') {
    const inner = (nested as Record<string, unknown>).resources
    if (Array.isArray(inner)) return inner as ResourceShape[]
  }
  return []
}

export async function collectAgentLimits(
  context: CollectorContext
): Promise<DriftSignalResult> {
  const startedAt = Date.now()

  if (context.environments.length === 0) {
    return unavailable(
      'agentLimits',
      'No environments were resolved, so agent limits could not be read.',
      startedAt
    )
  }

  const token = await getPowerPlatformTokenForUser()
  const targets = context.environments.slice(0, MAX_ENVIRONMENT_FANOUT)
  const truncated = context.environments.length > targets.length

  const results = await mapWithConcurrency(targets, FANOUT_CONCURRENCY, async (env) => {
    const url =
      `${LICENSING_BASE}/environments/${encodeURIComponent(env.environmentId)}` +
      `/entitlements/MCSMessages/resources?api-version=${API_VERSION}`
    const response = await fetchJson<unknown>(
      url,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      'agentLimits'
    )
    return { env, response }
  })

  const facts: DriftFact[] = []
  let failures = 0
  let environmentsRead = 0

  for (const { env, response } of results) {
    if (!response.ok) {
      // 404 means the environment has no Copilot Studio entitlement at all.
      if (response.status !== 404) failures += 1
      continue
    }
    environmentsRead += 1

    for (const resource of extractResources(response.data)) {
      const resourceId = toStringOrNull(resource.resourceId) ?? toStringOrNull(resource.id)
      if (!resourceId) continue

      const label =
        toStringOrNull(resource.metadata?.ResourceName) ??
        toStringOrNull(resource.name) ??
        resourceId

      const threshold = resource.threshold ?? {}

      facts.push({
        // Scope by environment so the same agent id in two environments cannot
        // collide into one fact.
        key: `${env.environmentId}|${resourceId}`,
        label: `${label} (${env.displayName})`,
        attributes: {
          // A null limit means "uncapped", which is meaningfully different from
          // a limit of 0 and must survive the diff as its own value.
          limit: toNumber(threshold.limit),
          notificationThreshold: toNumber(threshold.notificationThreshold),
          notifyIfOverCapacity: toBoolOrNull(threshold.notifyIfOverCapacity),
          stopIfOverCapacity: toBoolOrNull(threshold.stopIfOverCapacity),
        },
        context: {
          environmentId: env.environmentId,
          environmentName: env.displayName,
          resourceId,
          // Consumption is context, not a diffed attribute — it moves every day
          // and would otherwise drown the real threshold changes.
          consumed: toNumber(resource.consumed),
        },
      })
    }
  }

  if (environmentsRead === 0 && failures > 0) {
    return unavailable(
      'agentLimits',
      'The agent threshold API did not return a result for any environment.',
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

  return {
    signal: 'agentLimits',
    status: 'ok',
    facts,
    note: notes.length > 0 ? notes.join(' ') : undefined,
    durationMs: Date.now() - startedAt,
  }
}
