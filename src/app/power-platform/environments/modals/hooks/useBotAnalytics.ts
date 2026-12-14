import { useState, useEffect } from 'react'
import type { BotAnalyticsState } from '../types/botTypes'
import type { AgentAnalytics, Recommendation, TranscriptRetention, TranscriptSampling } from '@/types/agentAnalytics'

type AnalyticsByBotId = Record<string, BotAnalyticsState>

interface UseBotAnalyticsResult {
  analyticsByBotId: AnalyticsByBotId
}

export function useBotAnalytics(
  selectedBotId: string | null,
  resolvedInstanceUrl: string | null,
): UseBotAnalyticsResult {
  const [analyticsByBotId, setAnalyticsByBotId] = useState<AnalyticsByBotId>({})

  useEffect(() => {
    if (!selectedBotId) return
    if (analyticsByBotId[selectedBotId]) return

    void loadBotAnalytics(selectedBotId, resolvedInstanceUrl, setAnalyticsByBotId)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBotId, analyticsByBotId])

  return { analyticsByBotId }
}

async function loadBotAnalytics(
  botId: string,
  dvUrl: string | null,
  setAnalyticsByBotId: React.Dispatch<React.SetStateAction<AnalyticsByBotId>>,
): Promise<void> {
  if (!dvUrl) {
    setAnalyticsByBotId((prev) => ({
      ...prev,
      [botId]: {
        conversation: { loading: false, error: 'Instance URL not available for analytics', data: null },
        session: { loading: false, error: 'Instance URL not available for analytics', data: null },
        topics: { loading: false, error: 'Instance URL not available for analytics', data: null },
        csat: { loading: false, error: 'Instance URL not available for analytics', data: null },
      },
    }))
    return
  }

  const now = new Date()
  const start = new Date(now)
  start.setDate(start.getDate() - 30)

  setAnalyticsByBotId((prev) => ({
    ...prev,
    [botId]: {
      conversation: { loading: true, error: null, data: null },
      session: { loading: true, error: null, data: null },
      topics: { loading: true, error: null, data: null },
      csat: { loading: true, error: null, data: null },
    },
  }))

  try {
    const body = {
      instanceUrl: dvUrl,
      botId,
      startDate: start.toISOString(),
      endDate: now.toISOString(),
    }

    const [botRes, topicsRes, csatRes] = await Promise.all([
      fetch('/api/power-platform/dataverse/analytics/bot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      fetch('/api/power-platform/dataverse/analytics/topics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      fetch('/api/power-platform/dataverse/analytics/csat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    ])

    const [botPayload, topicsPayload, csatPayload] = await Promise.all([
      botRes.json().catch(() => null),
      topicsRes.json().catch(() => null),
      csatRes.json().catch(() => null),
    ])

    if (!botRes.ok) {
      const msg =
        botPayload?.error ||
        botPayload?.details?.error?.message ||
        botPayload?.statusText ||
        'Failed to load analytics'
      throw new Error(typeof msg === 'string' ? msg : 'Failed to load analytics')
    }

    setAnalyticsByBotId((prev) => ({
      ...prev,
      [botId]: {
        conversation: { loading: false, error: null, data: botPayload?.conversation ?? null },
        session: { loading: false, error: null, data: botPayload?.session ?? null },
        topics: {
          loading: false,
          error: topicsRes.ok ? null : topicsPayload?.error || 'Failed to load topic analytics',
          data: topicsRes.ok ? topicsPayload : null,
        },
        csat: {
          loading: false,
          error: csatRes.ok ? null : csatPayload?.error || 'Failed to load CSAT analytics',
          data: csatRes.ok ? csatPayload : null,
        },
      },
    }))
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Failed to load analytics'
    setAnalyticsByBotId((prev) => ({
      ...prev,
      [botId]: {
        conversation: { loading: false, error: message, data: null },
        session: { loading: false, error: message, data: null },
        topics: { loading: false, error: message, data: null },
        csat: { loading: false, error: message, data: null },
      },
    }))
  }
}

// ─── Rich agent analytics (mirrors /copilot-studio/[agentId] dashboard) ──────

interface AnalyticsResponse {
  analytics: AgentAnalytics | null
  recommendations: Recommendation[]
  transcriptCount: number
  cappedAt500: boolean
  sampling?: TranscriptSampling | null
  retention?: TranscriptRetention | null
}

interface UseAgentAnalyticsDetailResult {
  analytics: AgentAnalytics | null
  recommendations: Recommendation[]
  /** How much of the window was read, so a sample is never shown as the whole period. */
  sampling: TranscriptSampling | null
  retention: TranscriptRetention | null
  /** True when the read stopped early. Older responses carry only this flag. */
  capped: boolean
  loading: boolean
  error: string | null
}

const detailCache = new Map<string, AnalyticsResponse>()

export function useAgentAnalyticsDetail(
  botId: string | null,
  instanceUrl: string | null,
  windowDays: number = 30,
): UseAgentAnalyticsDetailResult {
  const [analytics, setAnalytics] = useState<AgentAnalytics | null>(null)
  const [recommendations, setRecommendations] = useState<Recommendation[]>([])
  const [coverage, setCoverage] = useState<{
    sampling: TranscriptSampling | null
    retention: TranscriptRetention | null
    capped: boolean
  }>({ sampling: null, retention: null, capped: false })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const coverageOf = (data: AnalyticsResponse) => ({
      sampling: data.sampling ?? null,
      retention: data.retention ?? null,
      capped: data.cappedAt500 === true,
    })

    if (!botId || !instanceUrl) {
      setAnalytics(null)
      setRecommendations([])
      setCoverage({ sampling: null, retention: null, capped: false })
      setLoading(false)
      setError(null)
      return
    }

    const key = `${instanceUrl}|${botId}|${windowDays}`
    const cached = detailCache.get(key)
    if (cached) {
      setAnalytics(cached.analytics)
      setRecommendations(cached.recommendations)
      setCoverage(coverageOf(cached))
      setLoading(false)
      setError(null)
      return
    }

    let cancelled = false
    setLoading(true)
    setError(null)

    fetch('/api/power-platform/copilot-studio/analytics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instanceUrl, botId, windowDays }),
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as AnalyticsResponse & { error?: string }
        if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`)
        return data
      })
      .then((data) => {
        if (cancelled) return
        detailCache.set(key, data)
        setAnalytics(data.analytics ?? null)
        setRecommendations(data.recommendations ?? [])
        setCoverage(coverageOf(data))
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'Failed to load analytics')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [botId, instanceUrl, windowDays])

  return { analytics, recommendations, ...coverage, loading, error }
}
