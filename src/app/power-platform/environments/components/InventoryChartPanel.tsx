'use client'

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { DataTable } from '@/components/ui/data-table'
import { InventoryAxisTick } from './InventoryAxisTick'

interface InventoryChartPanelProps<T = any> {
  title: string
  loading: boolean
  error: string | null
  data: T[] | null
  getItemName: (item: T) => string
  getItemValue: (item: T) => number
  tableHeaderName: string
  emptyMessage?: string
  pieColors: readonly string[]
  variant?: 'classic' | 'neutral'
  maxItems?: number
  showTable?: boolean
}

/**
 * InventoryChartPanel - Reusable component for displaying inventory analytics
 * 
 * Displays a bar chart with an optional data table for inventory counts.
 * Handles loading, error, and empty states uniformly.
 */
export default function InventoryChartPanel<T = any>({
  title,
  loading,
  error,
  data,
  getItemName,
  getItemValue,
  tableHeaderName,
  emptyMessage = 'No data available',
  pieColors,
  variant = 'classic',
  maxItems = 10,
  showTable = true
}: InventoryChartPanelProps<T>) {
  const safeData = Array.isArray(data) ? data : null

  const chartData = safeData
    ? safeData
        .map((item) => {
          const rawValue = getItemValue(item)
          const numericValue = typeof rawValue === 'number' ? rawValue : Number(rawValue)
          const value = Number.isFinite(numericValue) ? numericValue : 0
          const name = getItemName(item)

          return {
            name,
            value
          }
        })
        .sort((a, b) => b.value - a.value)
        .slice(0, Math.max(1, maxItems))
    : null

  const hasChartValues = !!chartData?.some((row) => row.value > 0)

  const styles =
    variant === 'neutral'
      ? {
          panel: 'portal-card min-w-0 border rounded-2xl flex flex-col',
          title: 'text-sm font-semibold text-[var(--portal-standard-text)] mb-2',
          subtleText: 'text-sm text-[var(--portal-standard-muted)]',
          mutedText: 'text-sm text-[var(--portal-standard-muted)]',
          errorText: 'text-sm text-[var(--portal-standard-danger-text)]'
        }
      : {
          panel: 'bg-(--portal-standard-surface) min-w-0 rounded-lg flex flex-col',
          title: 'font-semibold text-(--portal-standard-text) mb-3',
          subtleText: 'text-sm text-(--portal-standard-muted)',
          mutedText: 'text-sm text-(--portal-standard-muted)',
          errorText: 'text-sm text-(--portal-standard-danger-text)'
        }

  return (
    <div className={`${styles.panel} ${showTable ? 'min-h-[400px] p-4' : 'p-3 lg:p-2'}`}>
      <h3 className={styles.title}>{title}</h3>
      
      {loading && (
        <div className="flex items-center justify-center py-8">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-(--portal-standard-info-text) dark:border-blue-400"></div>
        </div>
      )}
      
      {error && (
        <div className={`${styles.errorText} py-4`}>
          {error}
        </div>
      )}
      
      {!loading && !error && !safeData && (
        <div className={`${styles.subtleText} py-4`}>{emptyMessage}</div>
      )}

      {!loading && !error && safeData && (
        <>
          {safeData.length === 0 ? (
            <div className={`${styles.subtleText} py-4`}>{emptyMessage}</div>
          ) : (
            <>
              {/* Top-N Bar Chart */}
              <div className={showTable ? 'h-[260px] mb-4' : 'h-64 lg:h-[184px] lg:min-h-[184px] lg:flex-1'}>
                {hasChartValues && chartData ? (
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <BarChart
                      data={chartData}
                      layout="vertical"
                      margin={{ top: 0, right: 12, left: 0, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--portal-chart-grid)"
                        horizontal={true}
                        vertical={false}
                      />
                      <XAxis
                        type="number"
                        allowDecimals={false}
                        stroke="var(--portal-chart-axis)"
                        tick={{ fill: 'var(--portal-chart-axis)', fontSize: 11, fontWeight: 500 }}
                        tickFormatter={(value) => Math.trunc(Number(value)).toLocaleString()}
                        axisLine={{ stroke: 'var(--portal-chart-grid)' }}
                      />
                      <YAxis
                        type="category"
                        dataKey="name"
                        stroke="var(--portal-chart-axis)"
                        tick={<InventoryAxisTick />}
                        width={120}
                        interval={0}
                        axisLine={{ stroke: 'var(--portal-chart-grid)' }}
                      />
                      <Tooltip
                        cursor={{ fill: '#262626', opacity: 0.5 }}
                        content={({ active, payload }: any) => {
                          if (!active || !payload?.length) return null
                          const row = payload[0]?.payload
                          const value = payload[0]?.value
                          return (
                            <div className="bg-(--portal-chart-tooltip-bg) border border-(--portal-chart-tooltip-border) rounded-xl p-4 shadow-2xl max-w-xs">
                              <p className="text-sm font-semibold text-(--portal-chart-tooltip-text) break-words mb-2">{row?.name}</p>
                              <div className="flex items-baseline gap-2">
                                <p className="text-2xl font-bold text-(--portal-standard-info-text)">
                                  {Number(value || 0).toLocaleString()}
                                </p>
                                <p className="text-xs text-(--portal-chart-tooltip-label)">count</p>
                              </div>
                            </div>
                          )
                        }}
                      />
                      <Bar
                        dataKey="value"
                        radius={[0, 6, 6, 0]}
                        animationDuration={800}
                        animationBegin={0}
                      >
                        {chartData.map((_, index) => (
                          <Cell
                            key={`cell-${index}`}
                            fill={pieColors[index % pieColors.length]}
                            style={{
                              filter: 'brightness(1.1)',
                              transition: 'all 0.3s ease'
                            }}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className={`h-full flex items-center justify-center ${styles.mutedText}`}>
                    {emptyMessage}
                  </div>
                )}
              </div>
              
              {showTable && (
                <div className="max-h-96 overflow-y-auto">
                  <DataTable<{ name: string; value: number }>
                    caption={`${title} table`}
                    columns={[
                      { key: 'name', header: tableHeaderName, rowHeader: true, className: 'text-xs wrap-anywhere', cell: (row) => <span title={row.name}>{row.name}</span> },
                      { key: 'count', header: 'Count', numeric: true, className: 'text-xs font-mono', cell: (row) => row.value.toLocaleString() },
                    ]}
                    rows={chartData || []}
                    getRowKey={(row, idx) => `${idx}-${row.name}`}
                  />
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
