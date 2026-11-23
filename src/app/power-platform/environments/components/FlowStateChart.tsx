'use client'

import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from 'recharts'

interface FlowStateData {
  name: string
  value: number
  color: string
  [key: string]: string | number | undefined
}

interface FlowStateChartProps {
  data: Array<{
    flowState: string
    flowCount: number
  }>
  loading?: boolean
}

export function FlowStateChart({ data, loading }: FlowStateChartProps) {
  if (loading) {
    return (
      <div className="h-[300px] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-(--portal-standard-info-text)"></div>
          <p className="text-sm text-(--portal-standard-muted)">Loading flow states...</p>
        </div>
      </div>
    )
  }

  // Map flow states to displayable data with colors
  const stateColorMap: Record<string, { label: string; color: string }> = {
    'Started': { label: 'Started', color: '#22c55e' }, // green-500
    'Stopped': { label: 'Stopped', color: '#ef4444' }, // red-500
    'Suspended': { label: 'Suspended', color: '#f59e0b' }, // amber-500
  }

  const chartData: FlowStateData[] = data
    .map(item => {
      const state = item.flowState || 'Unknown'
      const mapping = stateColorMap[state] || { label: state, color: '#6b7280' } // gray-500
      return {
        name: mapping.label,
        value: item.flowCount || 0,
        color: mapping.color
      }
    })
    .filter(item => item.value > 0)

  if (chartData.length === 0) {
    return (
      <div className="h-[300px] flex items-center justify-center text-(--portal-standard-muted) text-sm">
        No flow state data available
      </div>
    )
  }

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const total = chartData.reduce((sum, d) => sum + d.value, 0)
      const percentage = ((payload[0].value / total) * 100).toFixed(1)
      
      return (
        <div className="bg-neutral-900 border border-neutral-800 rounded-lg p-3 shadow-xl">
          <p className="text-sm font-medium text-neutral-200">{payload[0].name}</p>
          <p className="text-lg font-semibold" style={{ color: payload[0].payload.color }}>
            {payload[0].value.toLocaleString()} {payload[0].value === 1 ? 'flow' : 'flows'}
          </p>
          <p className="text-xs text-(--portal-standard-muted) mt-1">
            {percentage}% of total
          </p>
        </div>
      )
    }
    return null
  }

  const CustomLegend = ({ payload }: any) => {
    return (
      <div className="flex justify-center gap-4 mt-4 flex-wrap">
        {payload.map((entry: any, index: number) => (
          <div key={`legend-${index}`} className="flex items-center gap-2">
            <div 
              className="w-3 h-3 rounded-full" 
              style={{ backgroundColor: entry.color }}
            ></div>
            <span className="text-xs font-medium text-neutral-300">{entry.value}</span>
            <span className="text-xs text-(--portal-standard-muted)">
              {entry.payload.value.toLocaleString()}
            </span>
          </div>
        ))}
      </div>
    )
  }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <PieChart>
        <Pie
          data={chartData}
          cx="50%"
          cy="50%"
          labelLine={false}
          label={({ name, percent }) => `${name}: ${((percent ?? 0) * 100).toFixed(0)}%`}
          outerRadius={80}
          fill="#8884d8"
          dataKey="value"
        >
          {chartData.map((entry, index) => (
            <Cell key={`cell-${index}`} fill={entry.color} />
          ))}
        </Pie>
        <Tooltip content={<CustomTooltip />} />
        <Legend content={<CustomLegend />} />
      </PieChart>
    </ResponsiveContainer>
  )
}
