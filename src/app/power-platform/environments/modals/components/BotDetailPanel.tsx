'use client'

import dynamic from 'next/dynamic'
import { useMemo, useState } from 'react'
import type { Bot, BotAnalyticsState, ConnectionRefMap, QuarantineStatus, ConsentBypassStatus } from '../types/botTypes'
import type { CopilotStudioAgent } from '@/types/agentAnalytics'
import BotInfoPanel from './BotInfoPanel'
import GptMetadataPanel from './GptMetadataPanel'
import BotAnalyticsPanel from './BotAnalyticsPanel'
import BotConfigurationPanel from './BotConfigurationPanel'
import BotComponentsList from './BotComponentsList'
import TranscriptsPanel from './TranscriptsPanel'
import { useAgentAnalyticsDetail } from '../hooks/useBotAnalytics'
import AgentGenerationBadge from '@/components/AgentGenerationBadge'
import AgentInventoryDetails from '@/components/AgentInventoryDetails'

const AppInsightsTelemetryPanel = dynamic(
  () => import('@/app/power-platform/copilot-studio/[agentId]/components/AppInsightsTelemetryPanel'),
  {
    ssr: false,
    loading: () => <div className="h-32 animate-pulse rounded bg-(--portal-standard-surface)" />,
  },
)

const AgentAnalyticsPanel = dynamic(
  () => import('@/app/power-platform/copilot-studio/[agentId]/components/AgentAnalyticsPanel'),
  {
    ssr: false,
    loading: () => <div className="h-48 animate-pulse rounded bg-(--portal-standard-surface)" />,
  },
)

interface BotDetailPanelProps {
  bot: Bot
  analytics: BotAnalyticsState | undefined
  resolvedInstanceUrl: string | null
  connectionRefMap: ConnectionRefMap
  connectionRefLoading: boolean
  quarantineStatuses: Record<string, QuarantineStatus>
  quarantineActionLoading: string | null
  quarantineError: string | null
  quarantineSuccess: string | null
  consentBypassStatuses: Record<string, ConsentBypassStatus>
  consentBypassActionLoading: string | null
  transcriptsOpen: boolean
  onTranscriptsToggle: () => void
  onQuarantineAction: (botId: string, quarantine: boolean) => Promise<void>
  onConsentBypassAction: (botId: string, adminConsentBypass: boolean) => Promise<void>
  onDeleteBot: (botId: string, botName?: string) => Promise<void>
  deleteActionLoading: string | null
  deleteError: string | null
  deleteSuccess: string | null
  environmentId?: string
  enrichedAgent?: CopilotStudioAgent | null
}

function channelBadgeClass(channel: string): string {
  const lower = channel.toLowerCase()
  if (lower.includes('teams')) return 'bg-portal-accent-violet-bg text-portal-accent-violet-fg'
  if (lower.includes('sharepoint')) return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
  if (lower.includes('web') || lower.includes('website')) return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
  if (lower.includes('m365') || lower.includes('365') || lower.includes('copilot')) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

export default function BotDetailPanel({
  bot: b,
  analytics,
  resolvedInstanceUrl,
  connectionRefMap,
  connectionRefLoading,
  quarantineStatuses,
  quarantineActionLoading,
  quarantineError,
  quarantineSuccess,
  consentBypassStatuses,
  consentBypassActionLoading,
  transcriptsOpen,
  onTranscriptsToggle,
  onQuarantineAction,
  onConsentBypassAction,
  onDeleteBot,
  deleteActionLoading,
  deleteError,
  deleteSuccess,
  environmentId,
  enrichedAgent,
}: BotDetailPanelProps) {
  const [showAppInsights, setShowAppInsights] = useState(false)
  const enriched = useMemo(() => enrichedAgent ?? null, [enrichedAgent])

  // Rich analytics (KPI cards, charts, citations, recommendations) — same as /copilot-studio/[agentId]
  const {
    analytics: detailAnalytics,
    recommendations: detailRecommendations,
    sampling: detailSampling,
    retention: detailRetention,
    capped: detailCapped,
    loading: detailLoading,
    error: detailError,
  } = useAgentAnalyticsDetail(b.botid ?? null, resolvedInstanceUrl)

  return (
    <div className="space-y-5">
      {/* Rich Agent Analytics — full KPI dashboard */}
      {b.botid && resolvedInstanceUrl && (
        <Section icon={<IconChart />} title="Agent analytics">
          <AgentAnalyticsPanel
            analytics={detailAnalytics}
            recommendations={detailRecommendations}
            loading={detailLoading}
            error={detailError}
            capped={detailCapped}
            sampling={detailSampling}
            retention={detailRetention}
          />
        </Section>
      )}

      {/* Basic Bot Info */}
      <Section icon={<IconInfo />} title="Agent details">
        <BotInfoPanel bot={b} />
      </Section>

      {/* Enriched inventory data — channels, AI model, Entra IDs, sharing, capabilities */}
      {enriched && (
        <Section icon={<IconTag />} title="Channels, identity & inventory">
          <div className="space-y-3">
            {enriched.channels && enriched.channels.length > 0 && (
              <div>
                <div className="text-xs text-(--portal-standard-muted) mb-1.5 font-medium">Published Channels</div>
                <div className="flex flex-wrap gap-1.5">
                  {enriched.channels.map((ch) => (
                    <span key={ch} className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${channelBadgeClass(ch)}`}>
                      {ch}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <dl className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 text-sm">
              {enriched.isCLIAgent != null && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Agent generation</dt>
                  <dd><AgentGenerationBadge isCLIAgent={enriched.isCLIAgent} /></dd>
                </div>
              )}
              {enriched.aiModel && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-0.5">AI Model</dt>
                  <dd className="font-mono text-xs text-(--portal-standard-text)">{enriched.aiModel}</dd>
                </div>
              )}
              {enriched.entraAgentId && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Entra Agent ID</dt>
                  <dd className="font-mono text-xs text-(--portal-standard-text) truncate" title={enriched.entraAgentId}>{enriched.entraAgentId}</dd>
                </div>
              )}
              {enriched.entraAppId && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Entra App ID</dt>
                  <dd className="font-mono text-xs text-(--portal-standard-text) truncate" title={enriched.entraAppId}>{enriched.entraAppId}</dd>
                </div>
              )}
            </dl>
            <AgentInventoryDetails agent={enriched} scope="panel" />
          </div>
        </Section>
      )}

      {/* GPT Component Metadata */}
      {(b.components ?? []).length > 0 && (
        <Section icon={<IconSparkle />} title="Generative AI metadata">
          <GptMetadataPanel
            bot={b}
            quarantineStatuses={quarantineStatuses}
            quarantineActionLoading={quarantineActionLoading}
            quarantineError={quarantineError}
            quarantineSuccess={quarantineSuccess}
            consentBypassStatuses={consentBypassStatuses}
            consentBypassActionLoading={consentBypassActionLoading}
            onQuarantineAction={onQuarantineAction}
            onConsentBypassAction={onConsentBypassAction}
          />
        </Section>
      )}

      {/* Dataverse Analytics (Preview) — supplementary metrics from analytics endpoints */}
      {b.botid && (
        <Section icon={<IconChart />} title="Dataverse analytics (preview)">
          <BotAnalyticsPanel
            botId={b.botid}
            analytics={analytics ?? {}}
            resolvedInstanceUrl={resolvedInstanceUrl}
          />
        </Section>
      )}

      {/* Bot Configuration */}
      {b.configuration && (
        <Section icon={<IconCog />} title="Bot configuration">
          <BotConfigurationPanel configuration={b.configuration} />
        </Section>
      )}

      {/* Conversation Transcripts */}
      {b.botid && resolvedInstanceUrl && (
        <Section
          icon={<IconChat />}
          title="Conversation transcripts"
          action={
            <button
              type="button"
              onClick={onTranscriptsToggle}
              className="portal-btn portal-btn-primary portal-btn-xs"
            >
              {transcriptsOpen ? 'Hide transcripts' : 'View transcripts'}
            </button>
          }
        >
          {transcriptsOpen ? (
            <TranscriptsPanel
              botId={b.botid}
              botName={b.name}
              instanceUrl={resolvedInstanceUrl}
            />
          ) : (
            <p className="text-sm text-(--portal-standard-muted)">
              Click <span className="font-medium">View transcripts</span> to load the most recent
              conversation transcripts for this agent.
            </p>
          )}
        </Section>
      )}

      {/* Bot Components */}
      <Section icon={<IconStack />} title={`Bot components (${b.components?.length || 0})`}>
        <BotComponentsList
          botId={b.botid ?? ''}
          components={b.components ?? []}
          connectionRefMap={connectionRefMap}
          connectionRefLoading={connectionRefLoading}
        />
      </Section>

      {/* App Insights Telemetry */}
      {(b.botid || environmentId) && (
        <Section
          icon={<IconActivity />}
          title="App Insights telemetry"
          action={
            !showAppInsights ? (
              <button
                type="button"
                onClick={() => setShowAppInsights(true)}
                className="portal-btn portal-btn-primary portal-btn-xs"
              >
                Load telemetry
              </button>
            ) : null
          }
        >
          {showAppInsights ? (
            <AppInsightsTelemetryPanel
              botId={b.botid ?? null}
              environmentId={environmentId ?? null}
            />
          ) : (
            <p className="text-sm text-(--portal-standard-muted)">
              Click <span className="font-medium">Load telemetry</span> to query Application
              Insights for this agent.
            </p>
          )}
        </Section>
      )}

      {/* Danger zone — delete */}
      {b.botid && (
        <AdminDeleteSection
          botId={b.botid}
          botName={b.name}
          onDeleteBot={onDeleteBot}
          deleteActionLoading={deleteActionLoading}
          deleteError={deleteError}
          deleteSuccess={deleteSuccess}
        />
      )}
    </div>
  )
}

// ─── Section wrapper ────────────────────────────────────────────────────────
function Section({
  icon,
  title,
  action,
  children,
}: {
  icon?: React.ReactNode
  title: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="portal-card border rounded-xl p-4 sm:p-5">
      <header className="flex items-center justify-between gap-3 mb-3">
        <h4 className="font-semibold text-(--portal-standard-text) flex items-center gap-2 text-sm">
          {icon && <span className="text-(--portal-standard-muted)">{icon}</span>}
          {title}
        </h4>
        {action && <div className="shrink-0">{action}</div>}
      </header>
      {children}
    </section>
  )
}

// ─── Inline icons ───────────────────────────────────────────────────────────
function IconInfo() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  )
}
function IconTag() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5a1.99 1.99 0 011.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.99 1.99 0 013 12V7a4 4 0 014-4z" />
    </svg>
  )
}
function IconSparkle() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L23 12l-6.714 2.143L14 21l-2.286-6.857L5 12l6.714-2.143L14 3z" />
    </svg>
  )
}
function IconChart() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
    </svg>
  )
}
function IconCog() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  )
}
function IconChat() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-3 3-3-3z" />
    </svg>
  )
}
function IconStack() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
    </svg>
  )
}
function IconActivity() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
    </svg>
  )
}

interface AdminDeleteSectionProps {
  botId: string
  botName?: string | null
  onDeleteBot: (botId: string, botName?: string) => Promise<void>
  deleteActionLoading: string | null
  deleteError: string | null
  deleteSuccess: string | null
}

function AdminDeleteSection({
  botId,
  botName,
  onDeleteBot,
  deleteActionLoading,
  deleteError,
  deleteSuccess,
}: AdminDeleteSectionProps) {
  const isLoading = deleteActionLoading === botId

  return (
    <section className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg)/40 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h4 className="font-semibold text-(--portal-standard-danger-text) text-sm flex items-center gap-2">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M5.07 19h13.86c1.54 0 2.5-1.67 1.73-3L13.73 4a2 2 0 00-3.46 0L3.34 16c-.77 1.33.19 3 1.73 3z" />
              </svg>
              Danger zone — Delete agent
            </h4>
            <p className="mt-1 text-xs text-(--portal-standard-danger-text) leading-snug">
              Permanently deletes this agent via the Power Platform Admin API
              (<span className="font-mono">api.powerplatform.com</span>). Removes the associated
              Microsoft Entra Agent ID where applicable. This action cannot be undone.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (isLoading) return
              void onDeleteBot(botId, botName ?? undefined)
            }}
            disabled={isLoading}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
              isLoading
                ? 'opacity-80 cursor-not-allowed bg-(--portal-standard-danger-bg) border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text)'
                : 'bg-red-600 hover:bg-red-700 border-(--portal-standard-danger-text) hover:border-(--portal-standard-danger-text) text-white shadow-sm'
            }`}
            title="Delete this agent permanently via the Power Platform Admin API"
          >
            {isLoading ? (
              <span className="inline-block w-3.5 h-3.5 border-2 border-(--portal-standard-danger-text)/30 border-t-transparent rounded-full animate-spin" />
            ) : (
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                />
              </svg>
            )}
            {isLoading ? 'Deleting…' : 'Delete Agent'}
          </button>
        </div>
        {(deleteSuccess || deleteError) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {deleteSuccess && (
              <span className="px-3 py-1.5 text-xs rounded bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/30">
                {deleteSuccess}
              </span>
            )}
            {deleteError && (
              <span className="px-3 py-1.5 text-xs rounded bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) border border-(--portal-standard-danger-text)/30">
                {deleteError}
              </span>
            )}
          </div>
        )}
    </section>
  )
}
