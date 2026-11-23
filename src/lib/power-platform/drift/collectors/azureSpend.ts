import 'server-only'

import { getAzureTokenForUser } from '@/lib/graphClient'
import {
  costManagementQuery,
  isCostManagementThrottled,
} from '@/lib/azure/costManagement'

import type { DriftFact, DriftSignalResult } from '../types'
import { fetchJson, round, toNumber, toStringOrNull, unavailable } from './shared'

/**
 * Month-to-date Azure spend on Power Platform meters, per subscription.
 *
 * This is the only signal that sees metered Dataverse storage — it never
 * triggers a capacity overage notification — and the only place P3 consumption
 * detail surfaces.
 *
 * References:
 *  - https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage
 *  - https://learn.microsoft.com/en-us/azure/templates/microsoft.powerplatform/accounts
 */

const ARM = 'https://management.azure.com'
const COST_API_VERSION = '2023-03-01'
const SUBSCRIPTIONS_API_VERSION = '2022-12-01'

/**
 * Resource providers that carry Power Platform metered spend. `accounts` is the
 * pay-as-you-go billing account resource; `enterprisePolicies` covers the
 * customer-managed-key and networking policy resources billed alongside it.
 */
const POWER_PLATFORM_SERVICE_NAMES = [
  'Power Platform',
  'Power Apps',
  'Power Automate',
  'Power Virtual Agents',
  'Microsoft Power Platform',
]

/** Bound the fan-out so a management-group-sized tenant cannot stall the report. */
const MAX_SUBSCRIPTIONS = 10

interface SubscriptionRow {
  subscriptionId?: string
  displayName?: string
  state?: string
}

interface CostQueryResult {
  properties?: {
    columns?: Array<{ name?: string; type?: string }>
    rows?: unknown[][]
  }
}

function monthStartUtc(): string {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
}

async function listSubscriptions(token: string): Promise<SubscriptionRow[]> {
  const response = await fetchJson<{ value?: SubscriptionRow[] }>(
    `${ARM}/subscriptions?api-version=${SUBSCRIPTIONS_API_VERSION}`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
    'azureSpend/subscriptions'
  )
  if (!response.ok) return []
  return (response.data.value ?? []).filter((sub) => sub.state === 'Enabled')
}

/**
 * Sum the cost column of a Cost Management response. The column order is not
 * guaranteed, so the cost column is located by name rather than by index.
 */
function sumCost(payload: CostQueryResult): number {
  const columns = payload.properties?.columns ?? []
  const rows = payload.properties?.rows ?? []

  const costIndex = columns.findIndex(
    (column) => column?.name === 'Cost' || column?.name === 'PreTaxCost'
  )
  if (costIndex < 0) return 0

  return rows.reduce<number>((total, row) => {
    const value = toNumber(row?.[costIndex])
    return total + (value ?? 0)
  }, 0)
}

function currencyOf(payload: CostQueryResult): string | null {
  const columns = payload.properties?.columns ?? []
  const rows = payload.properties?.rows ?? []
  const index = columns.findIndex((column) => column?.name === 'Currency')
  if (index < 0 || rows.length === 0) return null
  return toStringOrNull(rows[0]?.[index])
}

export async function collectAzureSpend(): Promise<DriftSignalResult> {
  const startedAt = Date.now()
  const token = await getAzureTokenForUser()

  const subscriptions = await listSubscriptions(token)
  if (subscriptions.length === 0) {
    return unavailable(
      'azureSpend',
      'No enabled Azure subscriptions were visible to your account.',
      startedAt
    )
  }

  const targets = subscriptions.slice(0, MAX_SUBSCRIPTIONS)
  const from = monthStartUtc()
  const to = new Date().toISOString()

  const facts: DriftFact[] = []
  let throttled = false
  let failures = 0

  // Sequential rather than parallel: Cost Management bills a shared tenant-wide
  // QPU budget, and bursting it would throttle every other cost feature in the
  // portal.
  for (const subscription of targets) {
    const subscriptionId = toStringOrNull(subscription.subscriptionId)
    if (!subscriptionId) continue

    const body = {
      type: 'ActualCost',
      timeframe: 'Custom',
      timePeriod: { from, to },
      dataset: {
        granularity: 'None',
        aggregation: { totalCost: { name: 'Cost', function: 'Sum' } },
        filter: {
          dimensions: {
            name: 'ServiceName',
            operator: 'In',
            values: POWER_PLATFORM_SERVICE_NAMES,
          },
        },
      },
    }

    try {
      const result = await costManagementQuery({
        url: `${ARM}/subscriptions/${subscriptionId}/providers/Microsoft.CostManagement/query?api-version=${COST_API_VERSION}`,
        accessToken: token,
        body,
        estimatedQpu: 1,
        label: 'pp-drift/azureSpend',
      })

      if (!result.ok) {
        failures += 1
        continue
      }

      const payload = result.data as CostQueryResult
      const cost = sumCost(payload)

      // Subscriptions with no Power Platform spend are omitted: adding a
      // zero-cost fact for every subscription in the tenant would bury the ones
      // that matter.
      if (cost <= 0) continue

      facts.push({
        key: subscriptionId,
        label: toStringOrNull(subscription.displayName) ?? subscriptionId,
        attributes: {
          monthToDateCost: round(cost, 2),
        },
        context: {
          subscriptionId,
          currency: currencyOf(payload),
          periodStart: from,
        },
      })
    } catch (error) {
      if (isCostManagementThrottled(error)) {
        throttled = true
        break
      }
      failures += 1
    }
  }

  if (facts.length === 0 && (throttled || failures === targets.length)) {
    return unavailable(
      'azureSpend',
      throttled
        ? 'Azure Cost Management is rate limiting requests. Try again shortly.'
        : 'The Azure Cost Management API did not return a result.',
      startedAt
    )
  }

  const notes: string[] = []
  if (subscriptions.length > targets.length) {
    notes.push(`Showing the first ${targets.length} of ${subscriptions.length} subscriptions.`)
  }
  if (throttled) notes.push('Partial result — Cost Management rate limited the remaining queries.')
  if (failures > 0) notes.push(`${failures} subscription(s) could not be read.`)

  return {
    signal: 'azureSpend',
    status: 'ok',
    facts,
    note: notes.length > 0 ? notes.join(' ') : undefined,
    durationMs: Date.now() - startedAt,
  }
}
