'use client'

import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, LineChart, Line, XAxis, YAxis, CartesianGrid, ReferenceLine } from 'recharts'
import { CircleStackIcon } from '@heroicons/react/24/outline'

interface EnvironmentCapacityDonutProps {
  dbActualMB: number
  fileActualMB: number
  logActualMB: number
  dbRatedMB: number
  fileRatedMB: number
  logRatedMB: number
  totalActualMB: number
  growth30dMB?: number | null
  isAuditEnabled?: boolean | null
  storageHistory?: Array<{
    date: string
    database: number | null
    log: number | null
    file: number | null
  }>
  formatBytes: (bytes: number) => string
}

// Recharts colors each series row inline (a dark default for Pie slices), so
// item text must be set explicitly alongside the card and label colors.
const TOOLTIP_STYLES = {
  contentStyle: {
    background: 'var(--portal-chart-tooltip-bg)',
    border: '1px solid var(--portal-chart-tooltip-border)',
    borderRadius: 10,
    color: 'var(--portal-chart-tooltip-text)',
  },
  labelStyle: { color: 'var(--portal-chart-tooltip-label)' },
  itemStyle: { color: 'var(--portal-chart-tooltip-text)' },
}

export function EnvironmentCapacityDonut({
  dbActualMB,
  fileActualMB,
  logActualMB,
  dbRatedMB,
  fileRatedMB,
  logRatedMB,
  totalActualMB,
  growth30dMB,
  isAuditEnabled,
  storageHistory = [],
  formatBytes,
}: EnvironmentCapacityDonutProps) {
  const capacitySlices = [
    {
      key: 'Database',
      label: 'Database',
      valueMB: dbActualMB,
      ratedMB: dbRatedMB,
      color: '#3b82f6',
    },
    {
      key: 'File',
      label: 'File Storage',
      valueMB: fileActualMB,
      ratedMB: fileRatedMB,
      color: '#a855f7',
    },
    {
      key: 'Log',
      label: 'Log Storage',
      valueMB: logActualMB,
      ratedMB: logRatedMB,
      color: '#f59e0b',
    },
  ].filter((slice) => slice.valueMB > 0)

  if (capacitySlices.length === 0) {
    return null
  }

  const ratedTotalMB = dbRatedMB + fileRatedMB + logRatedMB

  const runwaySeries = (() => {
    if (ratedTotalMB <= 0) return []

    const points = Array.isArray(storageHistory) ? storageHistory.filter((p) => p?.date) : []

    // If we have no history at all, synthesise a single "now" point from the live props
    const liveTotal = dbActualMB + fileActualMB + logActualMB
    const effectivePoints =
      points.length === 0 && liveTotal > 0
        ? [{ date: new Date().toISOString().slice(0, 10), database: dbActualMB, file: fileActualMB, log: logActualMB }]
        : points

    if (effectivePoints.length === 0) return []

    const totalsByDate = new Map<string, number>()
    for (const point of effectivePoints) {
      const total = Number(point.database || 0) + Number(point.file || 0) + Number(point.log || 0)
      totalsByDate.set(point.date, total)
    }

    // If there's only 1 snapshot, backfill a 30-day flat baseline so the chart renders immediately.
    // The flat line represents "at least this much was used" and will gradually show real trend
    // as more daily snapshots accumulate.
    if (totalsByDate.size === 1) {
      const [[singleDate, singleTotal]] = totalsByDate.entries()
      const anchor = new Date(singleDate)
      for (let i = 29; i >= 1; i--) {
        const d = new Date(anchor)
        d.setDate(d.getDate() - i)
        const key = d.toISOString().slice(0, 10)
        if (!totalsByDate.has(key)) totalsByDate.set(key, singleTotal)
      }
    }

    const end = new Date()
    end.setHours(0, 0, 0, 0)

    const start = new Date(end)
    start.setDate(start.getDate() - 29)

    const series: Array<{ date: string; usedPct: number; usedMB: number; trendPct: number }> = []
    let lastKnownTotal: number | null = null

    for (let i = 0; i < 30; i += 1) {
      const d = new Date(start)
      d.setDate(start.getDate() + i)
      const dateKey = d.toISOString().slice(0, 10)
      const current = totalsByDate.get(dateKey)
      if (typeof current === 'number') {
        lastKnownTotal = current
      }

      if (lastKnownTotal === null) continue

      const usedPct = (lastKnownTotal / ratedTotalMB) * 100
      series.push({ date: dateKey.slice(5), usedPct, usedMB: lastKnownTotal, trendPct: usedPct })
    }

    // 7-day rolling average trend line
    for (let i = 0; i < series.length; i += 1) {
      const window = series.slice(Math.max(0, i - 6), i + 1)
      const avg = window.reduce((acc, p) => acc + p.usedPct, 0) / window.length
      series[i].trendPct = avg
    }

    return series
  })()

  const runway = (() => {
    if (runwaySeries.length < 2 || ratedTotalMB <= 0) return { daysTo90: null as number | null, daysTo100: null as number | null }

    const sample = runwaySeries.slice(-14)
    const first = sample[0]
    const last = sample[sample.length - 1]
    const deltaDays = sample.length - 1
    if (!first || !last || deltaDays <= 0) return { daysTo90: null, daysTo100: null }

    const slopePerDay = (last.usedPct - first.usedPct) / deltaDays
    if (slopePerDay <= 0) return { daysTo90: null, daysTo100: null }

    const daysTo90 = last.usedPct >= 90 ? 0 : Math.ceil((90 - last.usedPct) / slopePerDay)
    const daysTo100 = last.usedPct >= 100 ? 0 : Math.ceil((100 - last.usedPct) / slopePerDay)
    return { daysTo90, daysTo100 }
  })()

  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-3 shadow-lg hover:border-neutral-700 hover:shadow-xl transition-all duration-300 group">
      {/* Header */}
      <div className="flex items-start justify-between mb-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-portal-accent-cyan-bg-on-dark border border-portal-accent-cyan-border-on-dark flex items-center justify-center group-hover:scale-110 transition-transform duration-300">
            <CircleStackIcon className="w-3.5 h-3.5 text-portal-accent-cyan-fg-on-dark" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-neutral-200 leading-tight">Dataverse Storage</h3>
            <p className="text-[11px] text-white/60">Total used capacity</p>
          </div>
        </div>
        {isAuditEnabled !== undefined && isAuditEnabled !== null && (
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
            isAuditEnabled
              ? 'bg-emerald-900/60 text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/50'
              : 'bg-red-900/60 text-(--portal-standard-danger-text) border border-(--portal-standard-danger-text)/50'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${isAuditEnabled ? 'bg-emerald-400' : 'bg-red-400'}`} />
            {isAuditEnabled ? 'Auditing On' : 'Auditing Off'}
          </span>
        )}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,540px)] lg:justify-between gap-3 items-center">
        <div>
          <div className="relative h-32">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={capacitySlices}
                  dataKey="valueMB"
                  nameKey="label"
                  innerRadius={38}
                  outerRadius={58}
                  paddingAngle={3}
                  cornerRadius={6}
                  stroke="none"
                >
                  {capacitySlices.map((slice) => (
                    <Cell key={slice.key} fill={slice.color} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(value, _name, payload) => {
                    const v = Number(value ?? 0)
                    const rated = Number((payload as { payload?: { ratedMB?: number } } | undefined)?.payload?.ratedMB ?? 0)
                    const used = formatBytes(v * 1024 * 1024)
                    const ratedText = rated > 0 ? ` / ${formatBytes(rated * 1024 * 1024)}` : ''
                    return [`${used}${ratedText}`, 'Used']
                  }}
                  // Paint the tooltip above the absolutely positioned center label.
                  wrapperStyle={{ zIndex: 20 }}
                  {...TOOLTIP_STYLES}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <div className="text-[11px] uppercase tracking-wide text-white/60">Total Used</div>
              <div className="text-sm font-semibold text-neutral-100 tabular-nums">
                {formatBytes(totalActualMB * 1024 * 1024)}
              </div>
            </div>
          </div>
        </div>

        <div className="w-full lg:max-w-[540px] grid grid-cols-1 gap-2">
          {capacitySlices.map((slice) => (
            <div key={slice.key} className="flex items-center justify-between rounded-lg border border-neutral-700/50 bg-neutral-800/35 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: slice.color }} />
                <span className="text-xs font-semibold text-neutral-200">{slice.label}</span>
              </div>
              <span className="text-xs font-bold text-neutral-100 tabular-nums">
                {formatBytes(slice.valueMB * 1024 * 1024)}
                {slice.ratedMB > 0 && (
                  <span className="text-white/60 font-normal"> / {formatBytes(slice.ratedMB * 1024 * 1024)}</span>
                )}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-3 pt-3 border-t border-neutral-700/40">
        <div className="w-full lg:max-w-[540px] lg:ml-auto flex items-center justify-between rounded-lg border border-neutral-700/50 bg-neutral-800/35 px-3 py-2">
          <span className="text-xs font-semibold text-neutral-300">Growth (30d)</span>
          <span
            className={`text-xs font-bold tabular-nums ${
              typeof growth30dMB === 'number'
                ? growth30dMB > 0
                  ? 'text-(--portal-standard-warning-text)'
                  : growth30dMB < 0
                    ? 'text-(--portal-standard-success-text)'
                    : 'text-neutral-200'
                : 'text-white/60'
            }`}
          >
            {typeof growth30dMB === 'number'
              ? `${growth30dMB > 0 ? '+' : growth30dMB < 0 ? '-' : ''}${formatBytes(Math.abs(growth30dMB) * 1024 * 1024)}`
              : 'N/A'}
          </span>
        </div>

        {runwaySeries.length > 1 ? (
          <div className="mt-3 rounded-lg border border-neutral-700/50 bg-neutral-800/30 p-2">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="text-[11px] uppercase tracking-wide text-white/60">Capacity Runway (Last 30 Days)</div>
                {Array.isArray(storageHistory) && storageHistory.length < 2 && (
                  <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text) border border-(--portal-standard-warning-text)/30">
                    Live — trend builds daily
                  </span>
                )}
              </div>
              <div className="text-[11px] text-white/60">
                90%: {runway.daysTo90 === null ? 'N/A' : `${runway.daysTo90}d`} | 100%: {runway.daysTo100 === null ? 'N/A' : `${runway.daysTo100}d`}
              </div>
            </div>
            <div className="h-32">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={runwaySeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#262626" />
                  <XAxis dataKey="date" tick={{ fill: '#9ca3af', fontSize: 10 }} tickLine={false} axisLine={{ stroke: '#3f3f46' }} minTickGap={20} />
                  <YAxis
                    tick={{ fill: '#9ca3af', fontSize: 10 }}
                    tickLine={false}
                    axisLine={{ stroke: '#3f3f46' }}
                    width={48}
                    domain={[0, 110]}
                    tickFormatter={(value) => {
                      return `${Number(value).toFixed(0)}%`
                    }}
                  />
                  <ReferenceLine y={80} stroke="#f59e0b" strokeDasharray="4 4" />
                  <ReferenceLine y={90} stroke="#ef4444" strokeDasharray="4 4" />
                  <ReferenceLine y={100} stroke="#dc2626" />
                  <Tooltip
                    formatter={(value, name, payload) => {
                      const pct = `${Number(value || 0).toFixed(1)}%`
                      const usedMB = Number((payload as any)?.payload?.usedMB || 0)
                      const used = formatBytes(usedMB * 1024 * 1024)
                      if (name === 'trendPct') return [pct, '7d trend']
                      return [`${pct} (${used})`, 'Used']
                    }}
                    labelFormatter={(label) => `Date: ${label}`}
                    {...TOOLTIP_STYLES}
                  />
                  <Line type="monotone" dataKey="usedPct" stroke="#22d3ee" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="trendPct" stroke="#60a5fa" strokeWidth={2} strokeDasharray="4 3" dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
