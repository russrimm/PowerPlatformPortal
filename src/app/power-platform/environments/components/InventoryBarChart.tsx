'use client'

import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts'
import { formatResourceType } from '@/lib/utils'
import { InventoryAxisTick } from './InventoryAxisTick'

interface ResourceInventoryData {
  type: string
  resourceCount: number
}

interface InventoryBarChartProps {
  data: ResourceInventoryData[]
  maxItems?: number
}

const COLORS = [
  '#3b82f6', // blue-500 - Primary
  '#10b981', // green-500 - Secondary
  '#f59e0b', // amber-500 - Tertiary
  '#8b5cf6', // purple-500
  '#ec4899', // pink-500
  '#06b6d4', // cyan-500
  '#6366f1', // indigo-500
  '#14b8a6', // teal-500
]

export function InventoryBarChart({ data, maxItems }: InventoryBarChartProps) {
  // Aggregate by resource type across all environments
  const aggregatedData = data.reduce((acc, item) => {
    const type = item.type || ''
    if (!acc[type]) {
      acc[type] = { type, resourceCount: 0 }
    }
    acc[type].resourceCount += (item.resourceCount || 0)
    return acc
  }, {} as Record<string, ResourceInventoryData>)
  
  const aggregatedArray = Object.values(aggregatedData)
  
  const sortedData = aggregatedArray
    .sort((a, b) => (b.resourceCount || 0) - (a.resourceCount || 0))
    .slice(0, maxItems || aggregatedArray.length)
    .map(item => ({
      ...item,
      displayName: formatResourceType(item.type),
    }))
  
  if (sortedData.length === 0) {
    return (
      <div className="min-h-40 flex items-center justify-center text-[var(--portal-standard-muted)] text-sm">
        No inventory data available
      </div>
    )
  }

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const item = payload[0].payload
      const value = payload[0].value
      return (
        <div className="bg-(--portal-chart-tooltip-bg) border border-(--portal-chart-tooltip-border) rounded-xl p-4 shadow-2xl max-w-xs">
          <p className="text-sm font-semibold text-(--portal-chart-tooltip-text) break-words mb-2">{item.displayName}</p>
          <div className="flex items-baseline gap-2">
            <p className="text-2xl font-bold text-(--portal-standard-info-text)">
              {value.toLocaleString()}
            </p>
            <p className="text-xs text-(--portal-chart-tooltip-label)">resources</p>
          </div>
        </div>
      )
    }
    return null
  }

  return (
    <div className="h-40 flex-1 min-h-40 lg:h-32 lg:min-h-32">
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <BarChart 
        data={sortedData} 
        layout="vertical" 
        margin={{ top: 5, right: 8, left: 0, bottom: 0 }}
      >
        <CartesianGrid 
          strokeDasharray="3 3" 
          stroke="var(--portal-chart-grid)"
          horizontal={true}
          vertical={false}
        />
        <XAxis 
          type="number" 
          stroke="var(--portal-chart-axis)"
          tick={{ fill: 'var(--portal-chart-axis)', fontSize: 11, fontWeight: 500 }}
          tickFormatter={(value) => value.toLocaleString()}
          axisLine={{ stroke: 'var(--portal-chart-grid)' }}
        />
        <YAxis 
          type="category" 
          dataKey="displayName"
          stroke="var(--portal-chart-axis)"
          tick={<InventoryAxisTick maxCharacters={14} />}
          width={90}
          interval={0}
          axisLine={{ stroke: 'var(--portal-chart-grid)' }}
        />
        <Tooltip 
          content={<CustomTooltip />} 
          cursor={{ fill: '#262626', opacity: 0.5 }} 
        />
        <Bar 
          dataKey="resourceCount" 
          radius={[0, 6, 6, 0]}
          animationDuration={800}
          animationBegin={0}
        >
          {sortedData.map((entry, index) => (
            <Cell 
              key={`cell-${index}`} 
              fill={COLORS[index % COLORS.length]}
              style={{
                filter: 'brightness(1.1)',
                transition: 'all 0.3s ease'
              }}
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
    </div>
  )
}
