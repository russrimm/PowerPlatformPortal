'use client'

import type { BotAnalyticsState } from '../types/botTypes'
import {
  getFirstNumber,
  getFirstString,
  formatMetricNumber,
  formatRate,
  extractConversationsByDay,
} from '../utils/botFormatters'
import { describeTranscriptCoverage } from '@/app/power-platform/copilot-studio/[agentId]/components/coverageText'
import type { TranscriptSampling } from '@/types/agentAnalytics'
import ConversationsByDayChart from './ConversationsByDayChart'

interface BotAnalyticsPanelProps {
  botId: string
  analytics: BotAnalyticsState
  resolvedInstanceUrl: string | null
}

export default function BotAnalyticsPanel({
  analytics,
  resolvedInstanceUrl,
}: BotAnalyticsPanelProps) {
  const isLoading =
    analytics.conversation?.loading ||
    analytics.session?.loading ||
    analytics.topics?.loading ||
    analytics.csat?.loading

  const error =
    analytics.conversation?.error ||
    analytics.session?.error ||
    analytics.topics?.error ||
    analytics.csat?.error

  const hasData =
    analytics.conversation?.data ||
    analytics.session?.data ||
    analytics.topics?.data ||
    analytics.csat?.data

  return (
    <div className="space-y-3">
      {isLoading && (
        <span className="inline-flex items-center gap-2 px-3 py-1 text-xs font-medium rounded-full bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)">
          <span className="w-2 h-2 rounded-full bg-(--portal-standard-action) animate-pulse" />
          Loading analytics…
        </span>
      )}

      {!resolvedInstanceUrl && (
        <div className="px-4 py-2 text-sm bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) border border-(--portal-standard-warning-text)/30 rounded-lg">
          Analytics requires the Dataverse instance URL for this environment.
        </div>
      )}

      {error && (
        <div className="px-4 py-2 text-sm bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) border border-(--portal-standard-danger-text)/30 rounded-lg">
          <div className="font-medium">Analytics not available</div>
          <div className="text-xs mt-1 opacity-90">{error}</div>
        </div>
      )}

      {hasData && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <ConversationAnalyticsCard analytics={analytics} />
          <SessionAnalyticsCard analytics={analytics} />
          <TopicAnalyticsCard analytics={analytics} />
          <CsatAnalyticsCard analytics={analytics} />
        </div>
      )}
    </div>
  )
}

function ConversationAnalyticsCard({ analytics }: { analytics: BotAnalyticsState }) {
  const convo = analytics.conversation?.data
  const totalConvos = getFirstNumber(convo, [
    'totalConversations',
    'TotalConversations',
    'conversationCount',
    'ConversationCount',
  ])
  const avgUserMessagesPerConversation = getFirstNumber(convo, [
    'averageUserMessagesPerConversation',
    'AverageUserMessagesPerConversation',
    'averageMessagesPerConversation',
    'AverageMessagesPerConversation',
    'avgMessages',
    'AvgMessages',
  ])
  const sess = analytics.session?.data
  const averageDurationSeconds =
    getFirstNumber(convo, [
      'averageDurationSeconds',
      'AverageDurationSeconds',
      'averageSessionDurationSeconds',
      'AverageSessionDurationSeconds',
    ]) ??
    getFirstNumber(sess, [
      'averageDurationSeconds',
      'AverageDurationSeconds',
      'averageSessionDurationSeconds',
      'AverageSessionDurationSeconds',
      'avgDurationSeconds',
      'AvgDurationSeconds',
    ])
  const escalatedCount = getFirstNumber(convo, ['escalatedCount', 'EscalatedCount'])
  const escalationRate = getFirstNumber(convo, ['escalationRate', 'EscalationRate'])
  const period = getFirstString(convo, ['period', 'Period', 'timePeriod', 'TimePeriod'])
  const conversationsByDay = extractConversationsByDay(convo)
  const sampleNotice = describeTranscriptCoverage({
    sampling: (convo as { sampling?: TranscriptSampling } | null | undefined)?.sampling ?? null,
    windowDays: 30,
  }).sample

  return (
    <div className="portal-card border rounded-xl p-4 md:col-span-2">
      <div className="text-sm font-semibold text-(--portal-standard-text) mb-1">
        Conversation Analytics
      </div>
      <div className="text-xs text-(--portal-standard-muted) mb-3">
        Last 30 days{period ? ` (${period})` : ''}
      </div>
      {sampleNotice && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-2 text-xs mb-3">
          {sampleNotice}
        </div>
      )}
      <div className="text-sm text-(--portal-standard-text) space-y-1 mb-3">
        {totalConvos !== null && (
          <div>
            Total conversations: <span className="font-semibold">{totalConvos}</span>
          </div>
        )}
        {totalConvos === null && (
          <div className="text-(--portal-standard-muted)">
            Conversation totals are not available for this bot yet.
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <MetricCard
          label="Average User Messages per Conversation"
          value={formatMetricNumber(avgUserMessagesPerConversation)}
        />
        <MetricCard
          label="Average Duration in Seconds"
          value={formatMetricNumber(averageDurationSeconds)}
        />
        <MetricCard label="Escalated Count" value={formatMetricNumber(escalatedCount, 0)} />
        <MetricCard label="Escalation Rate" value={formatRate(escalationRate)} />
      </div>

      <ConversationsByDayChart points={conversationsByDay} />
    </div>
  )
}

function SessionAnalyticsCard({ analytics }: { analytics: BotAnalyticsState }) {
  const sess = analytics.session?.data
  const totalSessions = getFirstNumber(sess, [
    'totalSessions',
    'TotalSessions',
    'sessionCount',
    'SessionCount',
  ])
  const avgDuration = getFirstNumber(sess, [
    'averageSessionDurationSeconds',
    'AverageSessionDurationSeconds',
    'averageDurationSeconds',
    'AverageDurationSeconds',
    'avgDurationSeconds',
    'AvgDurationSeconds',
  ])

  return (
    <div className="portal-card border rounded-xl p-4">
      <div className="text-sm font-semibold text-(--portal-standard-text) mb-1">
        Session Analytics
      </div>
      <div className="text-xs text-(--portal-standard-muted) mb-3">Last 30 days</div>
      <div className="text-sm text-(--portal-standard-text) space-y-1">
        {totalSessions !== null && (
          <div>
            Total sessions: <span className="font-semibold">{totalSessions}</span>
          </div>
        )}
        {avgDuration !== null && (
          <div>
            Avg duration (s): <span className="font-semibold">{avgDuration}</span>
          </div>
        )}
        {totalSessions === null && avgDuration === null && (
          <div className="text-(--portal-standard-muted)">
            Session metrics are not available for this bot yet.
          </div>
        )}
      </div>
    </div>
  )
}

function TopicAnalyticsCard({ analytics }: { analytics: BotAnalyticsState }) {
  const topicsData = analytics.topics?.data
  const topics = Array.isArray(topicsData?.topics) ? topicsData.topics : []
  const topTopic = topics[0]

  return (
    <div className="portal-card border rounded-xl p-4">
      <div className="text-sm font-semibold text-(--portal-standard-text) mb-1">
        Topic Analytics
      </div>
      <div className="text-xs text-(--portal-standard-muted) mb-3">Last 30 days</div>
      <div className="text-sm text-(--portal-standard-text) space-y-1">
        {topTopic?.topicName && (
          <div>
            Top topic: <span className="font-semibold">{topTopic.topicName}</span>
          </div>
        )}
        {typeof topTopic?.conversations === 'number' && (
          <div>
            Conversations: <span className="font-semibold">{topTopic.conversations}</span>
          </div>
        )}
        {!topTopic?.topicName && topics.length === 0 && (
          <div className="text-(--portal-standard-muted)">
            (No topic signals found in transcripts.)
          </div>
        )}
      </div>
    </div>
  )
}

function CsatAnalyticsCard({ analytics }: { analytics: BotAnalyticsState }) {
  const csatData = analytics.csat?.data
  const avg = getFirstNumber(csatData, [
    'ratingAverage',
    'RatingAverage',
    'average',
    'Average',
  ])
  const rated = getFirstNumber(csatData, [
    'totalRatedConversations',
    'TotalRatedConversations',
    'ratedCount',
    'RatedCount',
  ])

  return (
    <div className="portal-card border rounded-xl p-4">
      <div className="text-sm font-semibold text-(--portal-standard-text) mb-1">
        CSAT Analytics
      </div>
      <div className="text-xs text-(--portal-standard-muted) mb-3">Last 30 days</div>
      <div className="text-sm text-(--portal-standard-text) space-y-1">
        {avg !== null && (
          <div>
            Average rating: <span className="font-semibold">{avg}</span>
          </div>
        )}
        {rated !== null && (
          <div>
            Rated conversations: <span className="font-semibold">{rated}</span>
          </div>
        )}
        {avg === null && rated === null && (
          <div className="text-(--portal-standard-muted)">
            (No CSAT signals found in transcripts.)
          </div>
        )}
      </div>
    </div>
  )
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-(--portal-standard-border)/70 bg-white/60 dark:bg-(--portal-standard-panel)/40 p-2">
      <div className="text-[11px] text-(--portal-standard-muted)">{label}</div>
      <div className="text-sm font-semibold text-(--portal-standard-text)">{value}</div>
    </div>
  )
}
