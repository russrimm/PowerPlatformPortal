'use client'

import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts'
import { useState } from 'react'

interface CapacityData {
  name: string
  value: number
  color: string
  gradient: string
  icon: string
  [key: string]: string | number | undefined
}

interface CapacityPieChartProps {
  totalDatabase: number
  totalLog: number
  totalFile: number
  formatBytes: (mb: number) => string
}

export function CapacityPieChart({ totalDatabase, totalLog, totalFile, formatBytes }: CapacityPieChartProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  
  const data: CapacityData[] = [
    { 
      name: 'Database', 
      value: totalDatabase, 
      color: '#a855f7',
      gradient: 'from-portal-accent-purple-solid to-portal-accent-purple-solid-hover',
      icon: '🗄️'
    },
    { 
      name: 'Log', 
      value: totalLog, 
      color: '#f97316',
      gradient: 'from-orange-500 to-orange-600',
      icon: '📋'
    },
    { 
      name: 'File', 
      value: totalFile, 
      color: '#06b6d4',
      gradient: 'from-portal-accent-cyan-solid to-portal-accent-cyan-solid-hover',
      icon: '📁'
    },
  ].filter(item => item.value > 0)

  if (data.length === 0) {
    return (
      <div className="min-h-40 flex items-center justify-center text-[var(--portal-standard-muted)] text-sm">
        No capacity data available
      </div>
    )
  }

  const totalCapacity = data.reduce((sum, d) => sum + d.value, 0)

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const percentage = ((payload[0].value / totalCapacity) * 100).toFixed(1)
      const item = payload[0].payload
      return (
        <div className="bg-(--portal-chart-tooltip-bg) border border-(--portal-chart-tooltip-border) rounded-xl p-4 shadow-2xl min-w-[180px]">
          <div className="flex items-center gap-2.5 mb-2">
            <span className="text-2xl">{item.icon}</span>
            <div>
              <p className="flex items-center gap-1.5 text-xs font-medium text-(--portal-chart-tooltip-label) uppercase tracking-wide">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} aria-hidden="true" />
                {payload[0].name}
              </p>
              <p className="text-2xl font-bold leading-tight text-(--portal-chart-tooltip-text)">
                {formatBytes(payload[0].value)}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-between pt-2 border-t border-(--portal-chart-tooltip-border)">
            <span className="text-xs text-(--portal-chart-tooltip-label)">Percentage</span>
            <span className="text-sm font-bold text-(--portal-chart-tooltip-text)">{percentage}%</span>
          </div>
        </div>
      )
    }
    return null
  }

  const onPieEnter = (_: any, index: number) => {
    setActiveIndex(index)
  }

  const onPieLeave = () => {
    setActiveIndex(null)
  }

  return (
    <div className="flex flex-1 min-h-40 flex-col items-center justify-center gap-2 lg:min-h-32 @min-[13rem]:flex-row">
      {/* Chart Container */}
      <div className="relative flex shrink-0 items-center justify-center">
        <ResponsiveContainer width={112} height={112}>
          <PieChart>
            <defs>
              <linearGradient id="purpleGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#a855f7" stopOpacity={1} />
                <stop offset="100%" stopColor="#9333ea" stopOpacity={1} />
              </linearGradient>
              <linearGradient id="orangeGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#f97316" stopOpacity={1} />
                <stop offset="100%" stopColor="#ea580c" stopOpacity={1} />
              </linearGradient>
              <linearGradient id="cyanGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#06b6d4" stopOpacity={1} />
                <stop offset="100%" stopColor="#0891b2" stopOpacity={1} />
              </linearGradient>
            </defs>
            <Pie
              data={data}
              cx="50%"
              cy="50%"
              innerRadius={38}
              outerRadius={50}
              cornerRadius={6}
              paddingAngle={3}
              dataKey="value"
              onMouseEnter={onPieEnter}
              onMouseLeave={onPieLeave}
              animationBegin={0}
              animationDuration={800}
            >
              {data.map((entry, index) => {
                const gradientId = entry.name === 'Database' ? 'purpleGradient' 
                  : entry.name === 'Log' ? 'orangeGradient' 
                  : 'cyanGradient'
                return (
                  <Cell 
                    key={`cell-${index}`} 
                    fill={`url(#${gradientId})`}
                    stroke="#171717"
                    strokeWidth={2}
                    style={{
                      filter: activeIndex === index ? 'brightness(1.3) drop-shadow(0 4px 6px rgba(0,0,0,0.3))' : 'brightness(1)',
                      transition: 'all 0.3s ease',
                      cursor: 'pointer'
                    }}
                  />
                )
              })}
            </Pie>
            <Tooltip
              content={<CustomTooltip />}
              wrapperStyle={{ zIndex: 60 }}
              cursor={{ fill: 'transparent' }}
            />
          </PieChart>
        </ResponsiveContainer>

        {/* Center Label */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="text-center">
            <p className="text-[10px] text-[var(--portal-standard-muted)] uppercase font-semibold">Total</p>
            <p className="text-sm font-bold text-[var(--portal-standard-text)] leading-tight">{formatBytes(totalCapacity)}</p>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex items-stretch justify-around w-full gap-2 @min-[13rem]:w-auto @min-[13rem]:min-w-0 @min-[13rem]:flex-1 @min-[13rem]:flex-col">
        {data.map((entry, index) => (
          <button
            key={`legend-${index}`}
            type="button"
            className="flex min-h-8 min-w-0 flex-1 flex-col items-center gap-1 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--portal-control-selected)]"
            onMouseEnter={() => setActiveIndex(index)}
            onMouseLeave={() => setActiveIndex(null)}
            onFocus={() => setActiveIndex(index)}
            onBlur={() => setActiveIndex(null)}
            aria-label={`${entry.name}: ${formatBytes(entry.value)}`}
          >
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: entry.color }} />
              <span className="text-[11px] text-[var(--portal-standard-muted)] leading-none">{entry.name}</span>
            </span>
            <span className="text-xs font-semibold text-[var(--portal-standard-text)] tabular-nums leading-none">
              {formatBytes(entry.value)}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
