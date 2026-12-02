import 'server-only'

import { getPowerPlatformTokenForUser } from '@/lib/graphClient'

import type { DriftFact, DriftSignalResult } from '../types'
import { fetchJson, round, toNumber, unavailable, upstreamFailure } from './shared'

/**
 * Dataverse capacity position — entitled versus consumed database, file, and
 * log capacity.
 *
 * The tenant receives admin notifications at the 15%, 5%, and overage
 * thresholds, but those are point-in-time emails. Tracking the consumption
 * percentage as drift gives the trend that the notifications do not.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/tenant-capacity-details/get-tenant-capacity-details
 */

const TENANT_CAPACITY_URL =
  'https://api.powerplatform.com/licensing/tenantCapacity?api-version=2022-03-01-preview'

interface CapacityBucket {
  allocated?: number
  consumed?: number
  entitled?: number
  actualConsumption?: number
  rated?: number
  units?: string
}

interface TenantCapacityResponse {
  tenantId?: string
  licenseModelType?: string
  capacityType?: Record<string, CapacityBucket>
  consumptionData?: Record<string, CapacityBucket>
}

/** Buckets the tenant capacity payload is expected to expose. */
const BUCKETS: Array<{ key: string; label: string; aliases: string[] }> = [
  { key: 'database', label: 'Database capacity', aliases: ['databaseCapacity', 'database'] },
  { key: 'file', label: 'File capacity', aliases: ['fileCapacity', 'file'] },
  { key: 'log', label: 'Log capacity', aliases: ['logCapacity', 'log'] },
]

function findBucket(
  payload: TenantCapacityResponse,
  aliases: readonly string[]
): CapacityBucket | null {
  const sources = [payload.capacityType, payload.consumptionData]
  for (const source of sources) {
    if (!source) continue
    for (const alias of aliases) {
      const bucket = source[alias]
      if (bucket && typeof bucket === 'object') return bucket
    }
  }
  return null
}

export async function collectDataverseCapacity(): Promise<DriftSignalResult> {
  const startedAt = Date.now()
  const token = await getPowerPlatformTokenForUser()

  const response = await fetchJson<TenantCapacityResponse>(
    TENANT_CAPACITY_URL,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
    'dataverseCapacity'
  )

  if (!response.ok) {
    return upstreamFailure(
      'dataverseCapacity',
      response.status,
      'The tenant capacity API did not return a result.',
      startedAt
    )
  }

  const facts: DriftFact[] = []

  for (const bucket of BUCKETS) {
    const data = findBucket(response.data, bucket.aliases)
    if (!data) continue

    const entitled = toNumber(data.entitled) ?? toNumber(data.allocated)
    const consumed = toNumber(data.actualConsumption) ?? toNumber(data.consumed)

    // Percentage rather than raw megabytes: raw consumption moves constantly,
    // while the percentage against entitlement is the number that determines
    // whether the tenant is about to pay for metered storage.
    const consumptionPercent =
      entitled != null && entitled > 0 && consumed != null
        ? round((consumed / entitled) * 100, 1)
        : null

    facts.push({
      key: bucket.key,
      label: bucket.label,
      attributes: {
        entitled,
        consumptionPercent,
        isOverage: consumptionPercent != null ? consumptionPercent > 100 : null,
      },
      context: {
        consumed,
        units: data.units ?? 'MB',
      },
    })
  }

  if (facts.length === 0) {
    return unavailable(
      'dataverseCapacity',
      'The tenant capacity API returned no recognizable capacity buckets.',
      startedAt
    )
  }

  return {
    signal: 'dataverseCapacity',
    status: 'ok',
    facts,
    durationMs: Date.now() - startedAt,
  }
}
