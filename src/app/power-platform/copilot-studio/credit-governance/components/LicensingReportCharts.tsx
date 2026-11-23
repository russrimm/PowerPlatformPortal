'use client'

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

import { formatCredits, type CreditDay, type CreditEnvironment } from '@/lib/copilot-studio/licensingReportChart'

/**
 * Charts for the Copilot Studio licensing report.
 *
 * Split out of the panel so recharts loads through `next/dynamic` instead of
 * with the credit-governance bundle. The recharts accessibility layer is off
 * because each chart is wrapped in a labeled `role="img"` figure and the full
 * report table is the keyboard- and screen-reader-accessible equivalent.
 */

export const PREPAID_COLOR = 'var(--portal-chart-blue)'
export const PAYG_COLOR = 'var(--portal-chart-magenta)'

const AXIS_TICK = { fontSize: 11, fill: 'var(--portal-chart-axis)' }
const AXIS_LINE = { stroke: 'var(--portal-chart-axis)' }
const HOVER_CURSOR = { fill: 'var(--portal-chart-grid)', fillOpacity: 0.25 }
// Used until the container is measured, so recharts does not warn about a -1 size.
const INITIAL_SIZE = { width: 320, height: 288 }
const compactFormatter = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

function tooltipValue(value: unknown): string {
  return formatCredits(Number(value))
}

function truncate(label: string): string {
  return label.length > 24 ? `${label.slice(0, 23)}…` : label
}

export function DailyCreditChart({ data }: { data: CreditDay[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%" initialDimension={INITIAL_SIZE}>
      <BarChart data={data} margin={{ top: 8, right: 16, bottom: 8, left: 0 }} accessibilityLayer={false}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--portal-chart-grid)" vertical={false} />
        <XAxis
          dataKey="date" tick={AXIS_TICK} tickLine={false} axisLine={AXIS_LINE}
          tickFormatter={(date: string) => date.slice(5)} interval="preserveStartEnd" minTickGap={16}
        />
        <YAxis
          tick={AXIS_TICK} tickLine={false} axisLine={AXIS_LINE} width={56}
          tickFormatter={(value: number) => compactFormatter.format(value)}
        />
        <Tooltip formatter={tooltipValue} labelFormatter={(date) => `${date} (UTC)`} cursor={HOVER_CURSOR} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar dataKey="prepaid" name="Prepaid credits" stackId="credits" fill={PREPAID_COLOR} />
        <Bar dataKey="payg" name="Pay-as-you-go credits" stackId="credits" fill={PAYG_COLOR} />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function EnvironmentCreditChart({ data }: { data: CreditEnvironment[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%" initialDimension={INITIAL_SIZE}>
      <BarChart data={data} layout="vertical" margin={{ top: 8, right: 16, bottom: 8, left: 0 }} accessibilityLayer={false}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--portal-chart-grid)" horizontal={false} />
        <XAxis
          type="number" tick={AXIS_TICK} tickLine={false} axisLine={AXIS_LINE}
          tickFormatter={(value: number) => compactFormatter.format(value)}
        />
        <YAxis
          type="category" dataKey="label" width={132} interval={0} tick={AXIS_TICK} tickLine={false} axisLine={AXIS_LINE}
          tickFormatter={truncate}
        />
        <Tooltip formatter={tooltipValue} cursor={HOVER_CURSOR} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar dataKey="prepaid" name="Prepaid credits" stackId="credits" fill={PREPAID_COLOR} />
        <Bar dataKey="payg" name="Pay-as-you-go credits" stackId="credits" fill={PAYG_COLOR} />
      </BarChart>
    </ResponsiveContainer>
  )
}
