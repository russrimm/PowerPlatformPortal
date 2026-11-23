import type { ConversationPoint } from '../types/botTypes'

export function getFirstNumber(obj: any, keys: string[]): number | null {
  if (!obj || typeof obj !== 'object') return null
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return null
}

export function getFirstString(obj: any, keys: string[]): string | null {
  if (!obj || typeof obj !== 'object') return null
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return null
}

export function getFirstArray(obj: any, keys: string[]): any[] | null {
  if (!obj || typeof obj !== 'object') return null
  for (const key of keys) {
    const value = obj[key]
    if (Array.isArray(value)) return value
  }
  return null
}

export function formatDayLabel(raw: string): string {
  const dt = new Date(raw)
  if (Number.isNaN(dt.getTime())) return raw
  return `${dt.getMonth() + 1}/${dt.getDate()}`
}

export function formatMetricNumber(value: number | null, fractionDigits = 1): string {
  if (value === null) return '-'
  if (Number.isInteger(value)) return value.toLocaleString()
  return value.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: fractionDigits,
  })
}

export function formatRate(value: number | null): string {
  if (value === null) return '-'
  const percent = value <= 1 ? value * 100 : value
  return `${formatMetricNumber(percent, 1)}%`
}

function toDayKey(dt: Date): string {
  return `${dt.getFullYear()}-${dt.getMonth() + 1}-${dt.getDate()}`
}

export function extractConversationsByDay(data: any): ConversationPoint[] {
  const series = getFirstArray(data, [
    'conversationsByDay',
    'ConversationsByDay',
    'dailyConversations',
    'DailyConversations',
  ])
  if (!series || !series.length) return []

  type DatedPoint = { label: string; value: number; date: Date | null }

  const normalized = series
    .map((entry, index): DatedPoint | null => {
      if (typeof entry === 'number' && Number.isFinite(entry)) {
        return { label: String(index + 1), value: entry, date: null }
      }
      if (!entry || typeof entry !== 'object') return null

      const value = getFirstNumber(entry, [
        'count',
        'conversationCount',
        'conversations',
        'total',
        'value',
      ])
      if (value === null) return null

      const rawLabel = getFirstString(entry, ['date', 'day', 'timestamp', 'periodStart', 'label'])
      const parsed = rawLabel ? new Date(rawLabel) : null
      const date = parsed && !Number.isNaN(parsed.getTime()) ? parsed : null
      return {
        label: rawLabel ? formatDayLabel(rawLabel) : String(index + 1),
        value,
        date,
      }
    })
    .filter((point): point is DatedPoint => Boolean(point))

  const datedPoints = normalized.filter((p): p is DatedPoint & { date: Date } => p.date !== null)

  if (!datedPoints.length) {
    return normalized.slice(-30).map(({ label, value }) => ({ label, value }))
  }

  const valuesByDay = new Map<string, number>()
  for (const point of datedPoints) {
    valuesByDay.set(toDayKey(point.date), point.value)
  }

  const latest = datedPoints.reduce(
    (max, p) => (p.date.getTime() > max.getTime() ? p.date : max),
    datedPoints[0].date,
  )
  const today = new Date()
  const endDate = latest.getTime() > today.getTime() ? latest : today

  const filled: ConversationPoint[] = []
  for (let i = 29; i >= 0; i -= 1) {
    const day = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate() - i)
    filled.push({
      label: `${day.getMonth() + 1}/${day.getDate()}`,
      value: valuesByDay.get(toDayKey(day)) ?? 0,
    })
  }
  return filled
}
