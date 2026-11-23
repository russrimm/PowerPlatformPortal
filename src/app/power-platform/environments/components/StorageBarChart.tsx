'use client'

import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts'

interface EnvironmentStorageData {
  name: string
  storage: number
  displayName: string
}

interface StorageBarChartProps {
  data: EnvironmentStorageData[]
  formatBytes: (mb: number) => string
}

const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#a855f7'] // blue, green, amber, red, purple

export function StorageBarChart({ data, formatBytes }: StorageBarChartProps) {
  if (data.length === 0) {
    return (
      <div className="h-[300px] flex items-center justify-center text-(--portal-standard-muted) text-sm">
        No storage data available
      </div>
    )
  }

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-neutral-900 border border-neutral-800 rounded-lg p-3 shadow-xl">
          <p className="text-sm font-medium text-neutral-200">{payload[0].payload.displayName}</p>
          <p className="text-lg font-semibold text-(--portal-standard-info-text)">
            {formatBytes(payload[0].value)}
          </p>
        </div>
      )
    }
    return null
  }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <BarChart data={data} layout="vertical" margin={{ top: 5, right: 30, left: 100, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#404040" />
        <XAxis 
          type="number" 
          stroke="#a3a3a3"
          tick={{ fill: '#a3a3a3', fontSize: 12 }}
          tickFormatter={(value) => formatBytes(value)}
        />
        <YAxis 
          type="category" 
          dataKey="name" 
          stroke="#a3a3a3"
          tick={{ fill: '#a3a3a3', fontSize: 12 }}
          width={90}
        />
        <Tooltip content={<CustomTooltip />} cursor={{ fill: '#262626' }} />
        <Bar dataKey="storage" radius={[0, 4, 4, 0]}>
          {data.map((entry, index) => (
            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
