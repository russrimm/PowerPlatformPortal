import {
  LicensingReportBilledDateSchema, type LicensingReportPreview, type LicensingReportRequest,
} from './licensingReportContracts'

export const MAX_CHART_ENVIRONMENTS = 10

export interface CreditSplit {
  prepaid: number
  payg: number
  total: number
}

export interface CreditDay extends CreditSplit {
  date: string
}

export interface CreditEnvironment extends CreditSplit {
  id: string
  label: string
  /** True for the single row that combines environments beyond the chart limit. */
  combined: boolean
}

export interface CreditChartModel {
  granularity: LicensingReportRequest['granularity']
  totals: CreditSplit
  environmentCount: number
  /** One point per billed date that has rows; empty for Summary reports. */
  daily: CreditDay[]
  peakDay: CreditDay | null
  /** Days in the requested range, when known. Compare with `daily.length` to spot missing days. */
  expectedDays: number | null
  /** Largest environments by consumption, plus one combined row when more exist. */
  environments: CreditEnvironment[]
  combinedEnvironmentCount: number
}

const REQUIRED = ['CapacityPackCreditsConsumed', 'PayGoConsumedQuantity'] as const
const MS_PER_DAY = 86_400_000
const MAX_PRECISE_CREDITS = Number.MAX_SAFE_INTEGER / 100

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

function split(prepaid: number, payg: number): CreditSplit {
  return { prepaid: round(prepaid), payg: round(payg), total: round(prepaid + payg) }
}

function inclusiveDays(range: Pick<LicensingReportRequest, 'startDate' | 'endDate'>): number | null {
  const start = Date.parse(`${range.startDate}T00:00:00Z`)
  const end = Date.parse(`${range.endDate}T00:00:00Z`)
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.round((end - start) / MS_PER_DAY) + 1 : null
}

/**
 * Aggregates validated BillingDetailsPerEnvironment rows for charting.
 *
 * Returns null when the rows cannot be charted faithfully (a required column is
 * missing, a quantity is not a finite number, or there are no rows) so the
 * caller shows the table and an explanation instead of a zero-filled chart.
 * AllocatedCapacityPackCredits is deliberately not aggregated: the report does not say
 * whether it repeats for every environment sharing an entitlement, so a sum
 * could overstate entitlement.
 */
export function buildCreditChartModel(
  preview: LicensingReportPreview,
  granularity: LicensingReportRequest['granularity'],
  range?: Pick<LicensingReportRequest, 'startDate' | 'endDate'>,
): CreditChartModel | null {
  const index = Object.fromEntries(preview.headers.map((header, position) => [header, position]))
  if (REQUIRED.some(name => index[name] === undefined) || preview.rows.length === 0) return null
  const dateIndex: number | undefined = index.BilledDate
  if (granularity === 'Daily' && dateIndex === undefined) return null

  const byDay = new Map<string, { prepaid: number; payg: number }>()
  const byEnvironment = new Map<string, { label: string; prepaid: number; payg: number }>()
  let prepaidTotal = 0
  let paygTotal = 0

  for (const row of preview.rows) {
    const prepaid = Number(row[index.CapacityPackCreditsConsumed])
    const payg = Number(row[index.PayGoConsumedQuantity])
    if (!row[index.CapacityPackCreditsConsumed] || !row[index.PayGoConsumedQuantity] ||
      !Number.isFinite(prepaid) || !Number.isFinite(payg) ||
      Math.abs(prepaid) > MAX_PRECISE_CREDITS || Math.abs(payg) > MAX_PRECISE_CREDITS) return null
    prepaidTotal += prepaid
    paygTotal += payg
    if (Math.abs(prepaidTotal) + Math.abs(paygTotal) > MAX_PRECISE_CREDITS) return null

    const environmentId = (row[index.EnvironmentID] ?? '').toLowerCase()
    const name = (row[index.EnvironmentName] ?? '').trim()
    // Unidentified rows share an explicit unknown bucket, not an invented environment ID.
    const key = environmentId || 'unknown-environment'
    const environment = byEnvironment.get(key) ?? { label: name || environmentId || 'Unknown environment', prepaid: 0, payg: 0 }
    environment.prepaid += prepaid
    environment.payg += payg
    byEnvironment.set(key, environment)

    if (granularity === 'Daily' && dateIndex !== undefined) {
      const parsedDate = LicensingReportBilledDateSchema.safeParse(row[dateIndex])
      if (!parsedDate.success) return null
      const date = parsedDate.data
      const day = byDay.get(date) ?? { prepaid: 0, payg: 0 }
      day.prepaid += prepaid
      day.payg += payg
      byDay.set(date, day)
    }
  }

  const daily = [...byDay.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([date, values]) => ({ date, ...split(values.prepaid, values.payg) }))
  const peakDay = daily.reduce<CreditDay | null>((peak, day) => (!peak || day.total > peak.total ? day : peak), null)

  const labelCounts = new Map<string, number>()
  for (const { label } of byEnvironment.values()) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
  const ranked: CreditEnvironment[] = [...byEnvironment.entries()].map(([id, value]) => ({
    id,
    // Identical display names must stay distinguishable on the axis and in the tooltip.
    label: (labelCounts.get(value.label) ?? 0) > 1 ? `${value.label} (${id.slice(0, 8)})` : value.label,
    combined: false,
    ...split(value.prepaid, value.payg),
  })).sort((left, right) => right.total - left.total || left.label.localeCompare(right.label))

  const shown = ranked.slice(0, MAX_CHART_ENVIRONMENTS)
  const rest = ranked.slice(MAX_CHART_ENVIRONMENTS)
  if (rest.length > 0) {
    shown.push({
      id: 'combined-environments',
      label: `${rest.length} other environments`,
      combined: true,
      ...split(rest.reduce((sum, item) => sum + item.prepaid, 0), rest.reduce((sum, item) => sum + item.payg, 0)),
    })
  }

  return {
    granularity,
    totals: split(prepaidTotal, paygTotal),
    environmentCount: [...byEnvironment.keys()].filter(key => key !== 'unknown-environment').length,
    daily,
    peakDay,
    expectedDays: range ? inclusiveDays(range) : null,
    environments: shown,
    combinedEnvironmentCount: rest.length,
  }
}

export interface FeatureCreditSummary {
  billed: number
  nonBilled: number
  total: number
  resourceCount: number
  highUsageRows: number[]
}

export function buildFeatureCreditSummary(preview: LicensingReportPreview, threshold = 1000): FeatureCreditSummary | null {
  const billedIndex = preview.headers.indexOf('BilledCredits')
  const nonBilledIndex = preview.headers.indexOf('NonBilledCredits')
  if (billedIndex < 0 || nonBilledIndex < 0 || !preview.rows.length || !Number.isFinite(threshold) || threshold < 0) return null
  const resources = new Set<string>()
  const highUsageRows: number[] = []
  let billed = 0
  let nonBilled = 0
  for (const [position, row] of preview.rows.entries()) {
    if (!row[billedIndex] || !row[nonBilledIndex]) return null
    const rowBilled = Number(row[billedIndex])
    const rowNonBilled = Number(row[nonBilledIndex])
    if (!Number.isFinite(rowBilled) || !Number.isFinite(rowNonBilled) ||
      Math.abs(rowBilled) > MAX_PRECISE_CREDITS || Math.abs(rowNonBilled) > MAX_PRECISE_CREDITS) return null
    billed += rowBilled
    nonBilled += rowNonBilled
    if (Math.abs(billed) + Math.abs(nonBilled) > MAX_PRECISE_CREDITS) return null
    if (rowBilled + rowNonBilled > threshold) highUsageRows.push(position)
    const resource = row[preview.headers.indexOf('ResourceID')]
    const environment = row[preview.headers.indexOf('EnvironmentID')]
    if (resource && environment) resources.add(`${environment.toLowerCase()}:${resource.toLowerCase()}`)
  }
  return { billed: round(billed), nonBilled: round(nonBilled), total: round(billed + nonBilled),
    resourceCount: resources.size, highUsageRows }
}

const creditFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

/** Display-only formatting; the report table keeps the original decimal text. */
export function formatCredits(value: number): string {
  if (value !== 0 && Math.abs(value) < 0.01) return value > 0 ? '<0.01' : '>-0.01'
  return creditFormatter.format(value)
}
