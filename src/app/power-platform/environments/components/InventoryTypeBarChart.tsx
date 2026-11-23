'use client'

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

export interface InventoryTypeDatum {
  name: string
  count: number
  fullType?: string
}

interface InventoryTypeBarChartProps {
  data: InventoryTypeDatum[]
}

/**
 * Horizontal bar chart of resource counts by type.
 *
 * Split out of InventoryModal so recharts loads through `next/dynamic` rather
 * than with the modal's own bundle — the same boundary AnalyticsTab and
 * EnvironmentsClient already use for StoragePieChart.
 */
export default function InventoryTypeBarChart({ data }: InventoryTypeBarChartProps) {
  const dataLength = data.length

  return (
    <ResponsiveContainer width="100%" height={Math.max(400, dataLength * 40)}>
      <BarChart data={data} layout="vertical" margin={{ top: 5, right: 30, left: 150, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#374151" opacity={0.3} />
        <XAxis type="number" stroke="#9CA3AF" />
        <YAxis
          dataKey="name"
          type="category"
          width={140}
          stroke="#9CA3AF"
          tick={{ fill: '#9CA3AF', fontSize: 12 }}
        />
        <Tooltip
          formatter={(value, _name, item) => [
            (value ?? 0).toLocaleString(),
            (item?.payload as InventoryTypeDatum | undefined)?.fullType,
          ]}
          contentStyle={{
            backgroundColor: '#1F2937',
            border: '1px solid #374151',
            borderRadius: '0.5rem',
            color: '#F9FAFB',
          }}
        />
        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
          {data.map((entry, index) => (
            <Cell
              key={entry.fullType ?? entry.name}
              fill={`hsl(${(index * 360) / dataLength}, 70%, 50%)`}
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
