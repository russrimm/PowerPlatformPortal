import 'server-only'

import {
  EntitlementInsightError,
  getTenantResourcesAcrossEnvironments,
  type TenantEnvironmentResourceSnapshot,
} from '@/lib/power-platform/entitlementInsight'

import type { DriftFact, DriftSignalResult } from '../types'
import { round, toNumber, toStringOrNull } from './shared'
import { authorizeInventoryTenant } from '@/lib/power-platform/inventoryAccess.server'

/**
 * Copilot credit consumption per agent.
 *
 * Backed by the documented Power Platform Licensing "Entitlement Insight" API
 * (`GET https://api.powerplatform.com/licensing/entitlements/MCSMessages/resources`,
 * via `@/lib/power-platform/entitlementInsight.ts`) — the same source the
 * Copilot Credits report uses. This collector previously called the
 * undocumented `licensing.powerplatform.microsoft.com/v2.0` host; that host is
 * no longer used anywhere in this app.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/entitlement-insight
 */

const MAX_PAGES = 20

function readMetadataString(metadata: Record<string, unknown> | null | undefined, keys: string[]): string | null {
  if (!metadata) return null
  for (const key of keys) {
    const value = metadata[key]
    if (typeof value === 'string' && value) return value
  }
  return null
}

function readMetadataNumber(metadata: Record<string, unknown> | null | undefined, keys: string[]): number | null {
  if (!metadata) return null
  for (const key of keys) {
    const value = metadata[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return null
}

/** First day of the current UTC month, `yyyy-MM-dd`. */
function monthStart(): string {
  const now = new Date()
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

export async function collectConsumption(
  tenantId: string,
  environmentNames: ReadonlyMap<string, string>
): Promise<DriftSignalResult> {
  const startedAt = Date.now()
  await authorizeInventoryTenant(tenantId)

  const fromDate = monthStart()
  const toDate = today()

  const resources: TenantEnvironmentResourceSnapshot[] = []
  let continuationToken: string | undefined
  let nextPage: string | undefined
  let page = 0

  do {
    const response = await getTenantResourcesAcrossEnvironments('MCSMessages', {
      fromDate,
      toDate,
      pageSize: 100,
      continuationToken,
      nextPage,
    })
    resources.push(...(response.value ?? []))
    continuationToken = response.continuationtoken || undefined
    nextPage = response.nextPage
    page += 1
  } while ((continuationToken || nextPage) && page < MAX_PAGES)
  if (continuationToken || nextPage) throw new EntitlementInsightError(502, 'Consumption inventory exceeded its page limit')

  const facts: DriftFact[] = resources.flatMap((resource) => {
    const name =
      readMetadataString(resource.metadata, ['ResourceName', 'resourceName', 'Name', 'name']) ??
      toStringOrNull(resource.resourceId)
    const environmentId = toStringOrNull(resource.environmentId)
    if (!name) return []

    const key = environmentId ? `${environmentId}|${name}` : name
    const environmentLabel = environmentId
      ? (environmentNames.get(environmentId) ?? environmentId)
      : 'Unknown environment'

    return [
      {
        key,
        label: `${name} (${environmentLabel})`,
        attributes: {
          // Rounded so ordinary day-to-day movement does not register as drift;
          // the engine's relative tolerance handles the rest.
          billedCredits: round(toNumber(resource.consumed) ?? 0, 0),
        },
        context: {
          environmentId,
          nonBilledCredits: readMetadataNumber(resource.metadata, [
            'nonBillableConsumed',
            'NonBillableConsumed',
            'NonBillableQuantity',
            'nonBillableQuantity',
          ]),
          asOfDate: toStringOrNull(resource.lastRefreshedDate),
        },
      } satisfies DriftFact,
    ]
  })

  return {
    signal: 'consumption',
    status: 'ok',
    facts,
    note: `Month to date, ${fromDate} to ${toDate}.`,
    durationMs: Date.now() - startedAt,
  }
}
