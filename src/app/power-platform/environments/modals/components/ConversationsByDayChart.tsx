'use client'

import type { ConversationPoint } from '../types/botTypes'
import { formatMetricNumber } from '../utils/botFormatters'

interface ConversationsByDayChartProps {
  points: ConversationPoint[]
}

export default function ConversationsByDayChart({ points }: ConversationsByDayChartProps) {
  if (!points.length) {
    return (
      <div className="mt-3 rounded border border-dashed border-(--portal-standard-border) p-3 text-xs text-(--portal-standard-muted)">
        No daily conversation trend available for the last 30 days.
      </div>
    )
  }

  const maxValue = Math.max(...points.map((point) => point.value), 1)
  const first = points[0]
  const last = points[points.length - 1]

  const rawTicks = [
    maxValue,
    Math.round(maxValue * 0.75),
    Math.round(maxValue * 0.5),
    Math.round(maxValue * 0.25),
    0,
  ]
  const yTicks = [...new Set(rawTicks)]

  return (
    <div className="mt-3">
      <div className="rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) p-2">
        <div className="h-36 flex gap-2">
          <div className="w-5 flex items-center justify-center">
            <span className="-rotate-90 whitespace-nowrap text-[10px] font-medium text-(--portal-standard-muted)">
              Total Conversations
            </span>
          </div>
          <div className="w-12 h-full flex flex-col justify-between text-[10px] text-(--portal-standard-muted) text-right pr-1">
            {yTicks.map((tick, index) => (
              <span key={`${tick}-${index}`}>{formatMetricNumber(tick, 0)}</span>
            ))}
          </div>
          <div className="flex-1 h-full relative">
            <div className="absolute inset-0 flex flex-col justify-between pointer-events-none">
              {yTicks.map((_, index) => (
                <div key={index} className="border-t border-(--portal-standard-border)/80" />
              ))}
            </div>
            <div className="h-full relative z-10 flex items-end gap-1">
              {points.map((point, index) => {
                const barHeight = Math.max(6, Math.round((point.value / maxValue) * 100))
                return (
                  <div
                    key={`${point.label}-${index}`}
                    className="flex-1 rounded-t bg-(--portal-standard-info-text)/80"
                    style={{ height: `${barHeight}%` }}
                    title={`${point.label}: ${point.value.toLocaleString()} conversations`}
                  />
                )
              })}
            </div>
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between text-[11px] text-(--portal-standard-muted)">
        <span>{first?.label}</span>
        <span>Conversations by day (30d)</span>
        <span>{last?.label}</span>
      </div>
    </div>
  )
}
