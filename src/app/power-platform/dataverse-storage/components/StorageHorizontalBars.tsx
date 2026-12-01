'use client'

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Cell,
} from 'recharts'
import { formatBytes } from '../../environments/utils/formatters'

interface Row {
  id: string
  name: string
  actual: number
  rated: number
  overage: number
}

interface StorageHorizontalBarsProps {
  data: Row[]
  barColor: string
  overageColor: string
}

interface TooltipPayloadEntry {
  payload?: Row
  value?: number
  dataKey?: string
}

interface CustomTooltipProps {
  active?: boolean
  payload?: TooltipPayloadEntry[]
  label?: string
}

function truncate(name: string, max = 28): string {
  if (name.length <= max) return name
  return `${name.slice(0, max - 1)}…`
}

function CustomTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  const row = payload[0]?.payload
  if (!row) return null
  return (
    <div className="rounded-lg border border-(--portal-chart-tooltip-border) bg-(--portal-chart-tooltip-bg) p-3 shadow-xl">
      <div className="mb-1 text-sm font-medium text-(--portal-chart-tooltip-text)">{row.name}</div>
      <div className="space-y-0.5 text-xs">
        <div className="flex items-center justify-between gap-6">
          <span className="text-(--portal-chart-tooltip-label)">Actual</span>
          <span className="font-medium text-(--portal-chart-tooltip-text) tabular-nums">{formatBytes(row.actual)}</span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="text-(--portal-chart-tooltip-label)">Rated</span>
          <span className="font-medium text-(--portal-chart-tooltip-text) tabular-nums">{formatBytes(row.rated)}</span>
        </div>
        {row.overage > 0 && (
          <div className="flex items-center justify-between gap-6">
            <span className="text-(--portal-standard-warning-text)">Overage</span>
            <span className="font-medium text-(--portal-standard-warning-text) tabular-nums">{formatBytes(row.overage)}</span>
          </div>
        )}
      </div>
    </div>
  )
}

export default function StorageHorizontalBars({
  data,
  barColor,
  overageColor,
}: StorageHorizontalBarsProps) {
  const chartData = data.map((d) => ({ ...d, name: truncate(d.name) }))
  // Dynamic height: ~38px per row, min 220, max 480
  const height = Math.max(220, Math.min(480, chartData.length * 42 + 30))

  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart
        data={chartData}
        layout="vertical"
        margin={{ top: 4, right: 24, left: 8, bottom: 4 }}
        barCategoryGap={10}
      >
        <CartesianGrid strokeDasharray="3 3" stroke="#262626" horizontal={false} />
        <XAxis
          type="number"
          stroke="#737373"
          tick={{ fill: '#a3a3a3', fontSize: 11 }}
          tickFormatter={(v) => formatBytes(Number(v))}
        />
        <YAxis
          type="category"
          dataKey="name"
          stroke="#737373"
          tick={{ fill: '#d4d4d4', fontSize: 12 }}
          width={180}
        />
        <Tooltip content={<CustomTooltip />} cursor={{ fill: 'rgba(255,255,255,0.04)' }} />
        <Bar dataKey="actual" stackId="usage" radius={[0, 0, 0, 0]} isAnimationActive={false}>
          {chartData.map((entry) => (
            <Cell key={`actual-${entry.id}`} fill={barColor} />
          ))}
        </Bar>
        <Bar dataKey="overage" stackId="usage" radius={[0, 4, 4, 0]} isAnimationActive={false}>
          {chartData.map((entry) => (
            <Cell key={`overage-${entry.id}`} fill={overageColor} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
