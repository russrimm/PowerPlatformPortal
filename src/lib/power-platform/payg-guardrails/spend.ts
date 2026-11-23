import 'server-only'

import {
  costManagementQuery,
  estimateQpuForRequest,
  isCostManagementThrottled,
} from '@/lib/azure/costManagement'
import { logger } from '@/lib/logger'

/**
 * Month-to-date Azure spend for a billing policy's billing instrument.
 *
 * A Power Platform billing policy points at an Azure resource group via its
 * `billingInstrument`, and every pay-as-you-go meter for the linked
 * environments is charged there. Scoping the Cost Management query to that
 * resource group therefore measures exactly what the policy is responsible for.
 *
 * ## The lag this signal carries
 *
 * Cost Management data is 8-24 hours behind actual consumption. That is a
 * property of the service, not of this code, and it is the reason the guardrail
 * also evaluates imported Copilot credits — a runaway agent shows up in credits
 * long before it shows up in dollars. Treat a passing cost check as "no known
 * breach as of yesterday", never as "safe right now".
 */

export interface AzureSpendResult {
  /** Month-to-date cost in the subscription's billing currency, or null. */
  amount: number | null
  currency?: string
  /** Reason the value is null. Never carries upstream error text. */
  unavailableReason?: string
  /** True when the tenant QPU budget was exhausted rather than a hard failure. */
  throttled?: boolean
}

/** First day of the current UTC month, as `yyyy-MM-dd`. */
export function currentMonthStart(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10)
}

/** Today in UTC, as `yyyy-MM-dd`. */
export function today(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/**
 * Query month-to-date actual cost for one subscription / resource group.
 *
 * Returns a result rather than throwing so a cost outage degrades that single
 * signal instead of aborting the whole evaluation — the credit signal must
 * still be able to trip.
 */
export async function getMonthToDateAzureCost(options: {
  accessToken: string
  subscriptionId: string
  resourceGroup?: string
  now?: Date
}): Promise<AzureSpendResult> {
  const { accessToken, subscriptionId, resourceGroup, now = new Date() } = options

  if (!subscriptionId?.trim()) {
    return { amount: null, unavailableReason: 'No Azure subscription on the billing policy' }
  }

  const scope = resourceGroup
    ? `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}`
    : `/subscriptions/${subscriptionId}`

  const from = currentMonthStart(now)
  const to = today(now)

  const body = {
    type: 'ActualCost',
    // Explicit window rather than `MonthToDate` so the period we report back to
    // the operator is the period we actually measured.
    timeframe: 'Custom',
    timePeriod: {
      from: `${from}T00:00:00+00:00`,
      to: `${to}T23:59:59+00:00`,
    },
    dataset: {
      granularity: 'None',
      aggregation: {
        totalCost: { name: 'Cost', function: 'Sum' },
      },
    },
  }

  const url = `https://management.azure.com${scope}/providers/Microsoft.CostManagement/query?api-version=2023-03-01`

  let result
  try {
    result = await costManagementQuery({
      url,
      accessToken,
      body,
      estimatedQpu: estimateQpuForRequest(body),
      label: 'payg-guardrail-cost',
    })
  } catch (error) {
    if (isCostManagementThrottled(error)) {
      logger.warn(
        '[PAYG Guardrail] Cost Management throttled while reading spend for %s',
        scope
      )
      return {
        amount: null,
        throttled: true,
        unavailableReason: 'Azure Cost Management is rate limited; spend not read this run',
      }
    }
    console.error('[PAYG Guardrail] Cost query threw for scope', scope, error)
    return { amount: null, unavailableReason: 'Azure cost could not be read' }
  }

  if (!result.ok) {
    // The upstream body can name resources the caller may not be entitled to
    // see, so it is logged and never returned.
    console.error(
      '[PAYG Guardrail] Cost query failed for scope',
      scope,
      result.status,
      result.errorText
    )
    return {
      amount: null,
      unavailableReason:
        result.status === 403
          ? 'No access to cost data for the billing policy subscription'
          : 'Azure cost could not be read',
    }
  }

  return parseCostQueryResponse(result.data)
}

/**
 * Pull the total and currency out of a Cost Management query response.
 *
 * The response is column-oriented (`columns[]` + `rows[][]`) and column order
 * is not guaranteed, so columns are located by name rather than by index.
 */
export function parseCostQueryResponse(data: unknown): AzureSpendResult {
  const properties = (data as { properties?: unknown })?.properties as
    | { columns?: { name?: string }[]; rows?: unknown[][] }
    | undefined

  const columns = properties?.columns
  const rows = properties?.rows

  if (!Array.isArray(columns) || !Array.isArray(rows)) {
    return { amount: null, unavailableReason: 'Azure returned no cost data' }
  }

  if (rows.length === 0) {
    // No usage yet this month is a legitimate zero, not a missing reading.
    return { amount: 0 }
  }

  const costIndex = columns.findIndex((c) => {
    const name = c?.name?.toLowerCase()
    return name === 'cost' || name === 'costusd' || name === 'pretaxcost'
  })
  const currencyIndex = columns.findIndex((c) => {
    const name = c?.name?.toLowerCase()
    return name === 'currency' || name === 'billingcurrency' || name === 'currencycode'
  })

  if (costIndex < 0) {
    return { amount: null, unavailableReason: 'Azure returned no cost column' }
  }

  let total = 0
  let currency: string | undefined

  for (const row of rows) {
    const raw = row?.[costIndex]
    const value = typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? ''))
    if (Number.isFinite(value)) total += value

    if (currency === undefined && currencyIndex >= 0) {
      const rawCurrency = row?.[currencyIndex]
      if (typeof rawCurrency === 'string' && rawCurrency.trim()) currency = rawCurrency.trim()
    }
  }

  // A NaN total would compare false against every threshold and silently
  // disarm the guardrail, so treat it as unreadable instead.
  if (!Number.isFinite(total)) {
    return { amount: null, unavailableReason: 'Azure returned an unreadable cost total' }
  }

  return { amount: total, currency }
}
