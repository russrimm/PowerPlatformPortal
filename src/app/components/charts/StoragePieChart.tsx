'use client'

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'

interface ChartDataItem {
  [key: string]: unknown
  color?: string
}

interface StoragePieChartProps {
  data: ChartDataItem[]
  colors?: readonly string[]
  dataKey?: string
  nameKey?: string
  innerRadius?: number
  outerRadius?: number
  showLabel?: boolean
  labelContent?: any
  height?: number
  tooltipFormatter?: any
  children?: React.ReactNode
}

export default function StoragePieChart({ 
  data, 
  colors, 
  dataKey = 'value',
  nameKey = 'name',
  innerRadius = 0,
  outerRadius = 70,
  showLabel = false,
  labelContent = null,
  height = 200,
  tooltipFormatter = null,
  children
}: StoragePieChartProps) {
  // Ensure we have valid data
  if (!data || data.length === 0) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-gray-500 dark:text-gray-400">
        No data available
      </div>
    )
  }

  return (
    <div style={{ width: '100%', height: `${height}px` }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={data}
            cx="50%"
            cy="50%"
            innerRadius={innerRadius}
            outerRadius={outerRadius}
            paddingAngle={2}
            dataKey={dataKey}
            nameKey={nameKey}
            label={showLabel ? (labelContent || true) : false}
          >
            {data.map((entry, index) => (
              <Cell key={`cell-${index}`} fill={colors?.[index] || entry.color || '#3b82f6'} />
            ))}
          </Pie>
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--portal-chart-tooltip-bg)',
              border: '1px solid var(--portal-chart-tooltip-border)',
              color: 'var(--portal-chart-tooltip-text)',
              borderRadius: '4px',
              padding: '8px'
            }}
            labelStyle={{ color: 'var(--portal-chart-tooltip-label)' }}
            itemStyle={{ color: 'var(--portal-chart-tooltip-text)' }}
            formatter={tooltipFormatter || ((value, name) => [value, name])}
          />
          {children}
        </PieChart>
      </ResponsiveContainer>
    </div>
  )
}
