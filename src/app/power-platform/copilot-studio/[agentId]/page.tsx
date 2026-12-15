'use client'

import dynamic from 'next/dynamic'
import { useEffect, useRef, useState } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import Image from 'next/image'
import { ArrowLeftIcon, ArrowTopRightOnSquareIcon, ArrowsRightLeftIcon, ArrowUpCircleIcon, ExclamationTriangleIcon, TrashIcon, BeakerIcon, CheckCircleIcon, CpuChipIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import type { AppInsightsConfig, AppInsightsResource } from '@/app/api/power-platform/copilot-studio/agents/[botId]/appinsights/route'
import AgentComponentsPanel from './components/AgentComponentsPanel'
import InstructionsAnalysisPanel from '@/app/components/InstructionsAnalysisPanel'
import ReassignOwnerModal from './components/ReassignOwnerModal'
import AgentOwnerSummary from './components/AgentOwnerSummary'
import { useAgentOwner } from './components/useAgentOwner'
import MigrationPrepModal from './components/MigrationPrepModal'
import AgentQuarantineControl from './components/AgentQuarantineControl'
import TranscriptsPanel from '@/app/power-platform/environments/modals/components/TranscriptsPanel'
import BotConfigurationPanel from '@/app/power-platform/environments/modals/components/BotConfigurationPanel'
import AgentGenerationBadge from '@/components/AgentGenerationBadge'
import AgentInventoryDetails from '@/components/AgentInventoryDetails'
import { useBotAnalytics } from '@/app/power-platform/environments/modals/hooks/useBotAnalytics'
import type {
  AgentAnalytics,
  Recommendation,
  CopilotStudioAgent,
  TranscriptRetention,
  TranscriptSampling,
} from '@/types/agentAnalytics'
import type { BotComponent } from '@/app/api/power-platform/copilot-studio/components/route'
import { useConfirm } from '@/components/ui/use-confirm'
import { buildNativePortalLink } from '@/lib/nativePortalLinks'
import { fetcher } from '@/lib/apiClient'
import { describeCollectionError } from '@/lib/hooks/useCollection'
import { formatCalendarDate } from '@/lib/time'
import {
  translateAuthMode,
  translateAuthTrigger,
  translateAccessControl,
  translateBotStatusCode,
  translateLanguage,
  parseGptMetadata,
  translateYamlKey,
} from '@/app/power-platform/environments/modals/utils/botParsers'
import HarnessUpgradeReadiness from '../components/HarnessUpgradeReadiness'

const AgentAnalyticsPanel = dynamic(() => import('./components/AgentAnalyticsPanel'), {
  ssr: false,
  loading: () => <div className="h-48 animate-pulse rounded bg-(--portal-standard-surface)" />,
})

const AppInsightsTelemetryPanel = dynamic(() => import('./components/AppInsightsTelemetryPanel'), {
  ssr: false,
  loading: () => <div className="h-48 animate-pulse rounded bg-(--portal-standard-surface)" />,
})

const AgentAnalyzerPanel = dynamic(() => import('./components/AgentAnalyzerPanel'), {
  ssr: false,
  loading: () => <div className="h-48 animate-pulse rounded bg-(--portal-standard-surface)" />,
})

const BotAnalyticsPanel = dynamic(
  () => import('@/app/power-platform/environments/modals/components/BotAnalyticsPanel'),
  {
    ssr: false,
    loading: () => <div className="h-48 animate-pulse rounded bg-(--portal-standard-surface)" />,
  },
)

type Tab = 'analytics' | 'components' | 'transcripts' | 'telemetry' | 'analyzer' | 'settings'

const TAB_LABELS: Record<Tab, string> = {
  analytics: 'Analytics',
  components: 'Components',
  transcripts: 'Transcripts',
  telemetry: 'App Insights',
  analyzer: 'Analyzer',
  settings: 'Settings & Instructions',
}

function formatDate(iso: string | null) {
  if (!iso) return 'Never'
  return formatCalendarDate(iso, '—')
}

function statusCodeBadgeClass(code: number | null | undefined): string {
  switch (code) {
    case 1: return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
    case 2: return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
    case 3: return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
    case 4: return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
    case 5: return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)' // MissingLicense
    default: return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
  }
}

function accessControlBadgeClass(policy: number | null | undefined): string {
  if (policy === 0 || policy === 3) return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
  if (policy === 1 || policy === 2) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

function authModeBadgeClass(mode: number | null | undefined): string {
  if (mode === 1) return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
  if (mode === 2 || mode === 3 || mode === 4) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

function orchestrationBadgeClass(mode: string | null | undefined): string {
  if (mode === 'Generative') return 'bg-portal-accent-violet-bg text-portal-accent-violet-fg'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

function componentStateBadgeClass(state: number | null | undefined): string {
  if (state === 0) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  if (state === 1) return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
  if (state === 2 || state === 3) return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

function translateComponentState(state: number | null | undefined): string {
  switch (state) {
    case 0: return 'Published'
    case 1: return 'Unpublished'
    case 2: return 'Deleted'
    case 3: return 'Deleted (unpublished)'
    default: return 'Unknown'
  }
}

function channelBadgeClass(channel: string): string {
  const lower = channel.toLowerCase()
  if (lower.includes('teams')) return 'bg-portal-accent-violet-bg text-portal-accent-violet-fg'
  if (lower.includes('sharepoint')) return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
  if (lower.includes('web') || lower.includes('website')) return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
  if (lower.includes('m365') || lower.includes('365') || lower.includes('copilot')) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

interface ToggleSettingProps {
  label: string
  description?: string
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  saving?: boolean
  error?: string | null
  variant?: 'default' | 'danger'
}

function ToggleSetting({ label, description, checked, onChange, disabled, saving, error, variant = 'default' }: ToggleSettingProps) {
  const onColor = variant === 'danger' ? 'bg-amber-500 dark:bg-amber-600' : 'bg-(--portal-standard-action) dark:bg-sky-500'
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-(--portal-standard-text)">{label}</span>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={label}
          disabled={disabled || saving}
          onClick={() => onChange(!checked)}
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-(--portal-standard-focus) dark:focus:ring-offset-slate-900 ${
            checked ? onColor : 'bg-(--portal-standard-border)/50'
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
              checked ? 'translate-x-[1.125rem]' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>
      {description && (
        <span className="text-[11px] text-(--portal-standard-muted)">{description}</span>
      )}
      {saving && (
        <span className="text-[10px] text-(--portal-standard-muted)">Saving…</span>
      )}
      {error && !saving && (
        <span className="text-[10px] text-(--portal-standard-danger-text)">{error}</span>
      )}
    </div>
  )
}

interface AnalyticsState {
  analytics: AgentAnalytics | null
  recommendations: Recommendation[]
  transcriptCount: number
  /** Older name for "the read stopped before the end of the window"; see `sampling`. */
  cappedAt500: boolean
  sampling?: TranscriptSampling | null
  retention?: TranscriptRetention | null
}

export default function AgentDetailPage() {
  const params = useParams()
  const searchParams = useSearchParams()
  const router = useRouter()
  const confirm = useConfirm()

  const agentId = decodeURIComponent(params.agentId as string)
  const instanceUrl = searchParams.get('instanceUrl') ?? ''
  const envName = searchParams.get('envName') ?? ''
  const agentNameParam = searchParams.get('agentName') ?? ''
  const environmentId = searchParams.get('environmentId') ?? ''

  const [tab, setTab] = useState<Tab>('analytics')
  const [analyticsState, setAnalyticsState] = useState<AnalyticsState>({
    analytics: null,
    recommendations: [],
    transcriptCount: 0,
    cappedAt500: false,
  })
  const [analyticsLoading, setAnalyticsLoading] = useState(true)
  const [analyticsError, setAnalyticsError] = useState<string | null>(null)
  const [showReassign, setShowReassign] = useState(false)
  const { state: ownerState, refresh: refreshOwner } = useAgentOwner(agentId, instanceUrl)
  const [ownerNotice, setOwnerNotice] = useState<{ scope: string; text: string } | null>(null)
  const [showMigrationPrep, setShowMigrationPrep] = useState(false)
  /** Include Copilot Studio test-pane sessions (isDesignMode=true) in analytics. */
  const [includeTests, setIncludeTests] = useState(false)

  // Delete state
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  // Togglable agent settings — track per-field save state so toggles stay independent
  type ToggleKey = 'active' | 'authTrigger'
  const [toggleSaving, setToggleSaving] = useState<Record<ToggleKey, boolean>>({
    active: false,
    authTrigger: false,
  })
  const [toggleError, setToggleError] = useState<Record<ToggleKey, string | null>>({
    active: null,
    authTrigger: null,
  })

  const setSavingFor = (key: ToggleKey, value: boolean) =>
    setToggleSaving((prev) => ({ ...prev, [key]: value }))
  const setErrorFor = (key: ToggleKey, value: string | null) =>
    setToggleError((prev) => ({ ...prev, [key]: value }))

  const handleDeleteAgent = async () => {
    if (!instanceUrl || !agentId) return
    const confirmed = await confirm({
      title: `Delete agent "${agentName}"?`,
      description: 'This action cannot be undone.',
      destructive: true,
      confirmText: 'Delete',
    })
    if (!confirmed) return

    setDeleteLoading(true)
    setDeleteError(null)
    try {
      const res = await fetch('/api/power-platform/bots/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botId: agentId, instanceUrl }),
      })
      const data = await res.json() as { error?: string }
      if (!res.ok) {
        setDeleteError(data?.error ?? 'Failed to delete agent')
        return
      }
      router.push('/power-platform/copilot-studio')
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : 'Failed to delete agent')
    } finally {
      setDeleteLoading(false)
    }
  }

  // Patch a Dataverse bot field (statecode / authenticationtrigger). Local state changes only
  // with the server-confirmed values, so an unconfirmed write is never shown as applied.
  async function patchBotField(
    key: ToggleKey,
    body: { active?: boolean; authenticationtrigger?: 0 | 1 },
  ) {
    if (!instanceUrl || !agentId) return
    setSavingFor(key, true)
    setErrorFor(key, null)

    try {
      const res = await fetch(`/api/power-platform/copilot-studio/agents/${encodeURIComponent(agentId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, ...body }),
      })
      const data = (await res.json()) as {
        error?: string
        statecode?: number
        statuscode?: number
        authenticationtrigger?: number
      }
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`)
      // Sync local state with server-confirmed values
      setAgentMeta((prev) =>
        prev
          ? {
              ...prev,
              statecode: data.statecode ?? prev.statecode,
              statuscode: data.statuscode ?? prev.statuscode,
              authenticationtrigger: data.authenticationtrigger ?? prev.authenticationtrigger,
            }
          : prev,
      )
    } catch (e) {
      setErrorFor(key, e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSavingFor(key, false)
    }
  }

  async function toggleActive(active: boolean) {
    await patchBotField('active', { active })
  }

  async function toggleAuthTrigger(always: boolean) {
    await patchBotField('authTrigger', { authenticationtrigger: always ? 1 : 0 })
  }

  // Settings tab: bot configuration + components for instructions
  const [botConfig, setBotConfig] = useState<string | null>(null)
  const [botConfigLoading, setBotConfigLoading] = useState(false)
  const [botConfigError, setBotConfigError] = useState<string | null>(null)
  const [settingsComponents, setSettingsComponents] = useState<BotComponent[]>([])
  const [settingsCompLoading, setSettingsCompLoading] = useState(false)
  const [settingsCompError, setSettingsCompError] = useState<string | null>(null)

  // Settings tab: App Insights configuration
  const [aiConfig, setAiConfig] = useState<AppInsightsConfig | null>(null)
  const [aiResource, setAiResource] = useState<AppInsightsResource | null>(null)
  const [aiResourceError, setAiResourceError] = useState<string | null>(null)
  const [aiConfigLoading, setAiConfigLoading] = useState(false)
  const [aiConfigError, setAiConfigError] = useState<string | null>(null)
  const [aiConfigSaving, setAiConfigSaving] = useState(false)
  const [aiConfigSaved, setAiConfigSaved] = useState(false)
  const [aiConfigSaveError, setAiConfigSaveError] = useState<string | null>(null)

  // Fetch agent info from the agents list for display metadata
  const [agentName, setAgentName] = useState<string>(agentNameParam || agentId)
  const [agentMeta, setAgentMeta] = useState<CopilotStudioAgent | null>(null)

  useEffect(() => {
    if (!instanceUrl) return
    // Load agent list to get the name + metadata. Failure leaves the id as the name.
    void fetcher<{ agents?: CopilotStudioAgent[] }>('/api/power-platform/copilot-studio/agents')
      .then((data) => {
        const agent = (data.agents ?? []).find((a) => a.botid === agentId)
        if (agent) {
          setAgentName(agent.name)
          setAgentMeta(agent)
        }
      })
      .catch(() => undefined)
  }, [agentId, instanceUrl])

  const analyticsRequest = useRef(0)

  const loadAnalytics = async (forceRefresh = false) => {
    if (!instanceUrl || !agentId) return
    const request = analyticsRequest.current + 1
    analyticsRequest.current = request
    setAnalyticsLoading(true)
    setAnalyticsError(null)
    try {
      // Refresh must read Dataverse again; without the flag a result cached for up to five minutes is returned.
      const res = await fetch(`/api/power-platform/copilot-studio/analytics${forceRefresh ? '?refresh=true' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, botId: agentId, windowDays: 30, includeTests }),
      })
      if (!res.ok) {
        const err = await res.json() as { error?: string }
        throw new Error(err.error ?? `HTTP ${res.status}`)
      }
      const data = await res.json() as AnalyticsState
      // A newer request (changed filter or agent) owns the displayed state.
      if (analyticsRequest.current !== request) return
      setAnalyticsState(data)
    } catch (e) {
      if (analyticsRequest.current !== request) return
      setAnalyticsError(e instanceof Error ? e.message : 'Failed to load analytics')
    } finally {
      if (analyticsRequest.current === request) setAnalyticsLoading(false)
    }
  }

  useEffect(() => {
    void loadAnalytics()
    return () => { analyticsRequest.current += 1 }
  }, [agentId, instanceUrl, includeTests]) // eslint-disable-line react-hooks/exhaustive-deps

  // Load settings data when Settings tab is selected
  useEffect(() => {
    if (tab !== 'settings' || !instanceUrl || !agentId) return
    // Fetch bot configuration
    if (botConfig === null && !botConfigLoading && !botConfigError) {
      setBotConfigLoading(true)
      fetcher<{ configuration?: string | null; error?: string }>(`/api/power-platform/copilot-studio/bot-config?instanceUrl=${encodeURIComponent(instanceUrl)}&botId=${encodeURIComponent(agentId)}`)
        .then((data) => {
          if (data.error) throw new Error(data.error)
          setBotConfig(data.configuration ?? null)
        })
        .catch((e: unknown) => setBotConfigError(describeCollectionError(e, 'the agent configuration').message))
        .finally(() => setBotConfigLoading(false))
    }
    // Fetch components for instruction extraction
    if (settingsComponents.length === 0 && !settingsCompLoading) {
      setSettingsCompLoading(true)
      setSettingsCompError(null)
      fetcher<{ components?: BotComponent[]; error?: string }>('/api/power-platform/copilot-studio/components', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, botId: agentId }),
      })
        .then((data) => {
          setSettingsComponents(data.components ?? [])
        })
        .catch((e: unknown) => setSettingsCompError(describeCollectionError(e, 'the agent instructions').message))
        .finally(() => setSettingsCompLoading(false))
    }
    // Fetch App Insights config
    if (!aiConfig && !aiConfigLoading && !aiConfigError && environmentId) {
      setAiConfigLoading(true)
      fetcher<{ config?: AppInsightsConfig; resource?: AppInsightsResource | null; resourceError?: string | null; error?: string }>(`/api/power-platform/copilot-studio/agents/${encodeURIComponent(agentId)}/appinsights?environmentId=${encodeURIComponent(environmentId)}`)
        .then((data) => {
          if (data.error) throw new Error(data.error)
          setAiConfig(data.config ?? null)
          setAiResource(data.resource ?? null)
          setAiResourceError(data.resourceError ?? null)
        })
        .catch((e: unknown) => setAiConfigError(describeCollectionError(e, 'the Application Insights configuration').message))
        .finally(() => setAiConfigLoading(false))
    }
  }, [tab, instanceUrl, agentId]) // eslint-disable-line react-hooks/exhaustive-deps

  async function saveAiConfig() {
    if (!aiConfig || !environmentId) return
    setAiConfigSaving(true)
    setAiConfigSaved(false)
    setAiConfigSaveError(null)
    try {
      const res = await fetch(`/api/power-platform/copilot-studio/agents/${encodeURIComponent(agentId)}/appinsights?environmentId=${encodeURIComponent(environmentId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(aiConfig),
      })
      const data = await res.json() as { config?: AppInsightsConfig; error?: string }
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`)
      if (data.config) setAiConfig(data.config)
      setAiConfigSaved(true)

      // Re-resolve the Application Insights resource since the connection string may have changed.
      setAiResource(null)
      setAiResourceError(null)
      try {
        const refresh = await fetch(`/api/power-platform/copilot-studio/agents/${encodeURIComponent(agentId)}/appinsights?environmentId=${encodeURIComponent(environmentId)}`)
        const refreshed = await refresh.json() as { resource?: AppInsightsResource | null; resourceError?: string | null }
        setAiResource(refreshed.resource ?? null)
        setAiResourceError(refreshed.resourceError ?? null)
      } catch {
        setAiResourceError('Saved, but the Application Insights resource could not be re-resolved. Refresh the page to check.')
      }
    } catch (e) {
      setAiConfigSaveError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setAiConfigSaving(false)
    }
  }

  const isActive = agentMeta?.statecode === 0
  // statecode is null when the Dataverse bot record could not be read; never present that as Inactive.
  const stateKnown = agentMeta?.statecode != null

  const ownerScope = `${agentId}|${instanceUrl}`
  const visibleOwnerNotice = ownerNotice?.scope === ownerScope ? ownerNotice.text : null
  // The agent list is cached, so after a reassignment only the live owner read is current.
  const identityOwnerName =
    ownerState.status === 'ready'
      ? ownerState.owner.displayName ?? 'Name unavailable'
      : ownerState.status === 'loading'
        ? 'Loading…'
        : 'Unavailable'

  // The reassign call succeeding is not proof the new owner is visible yet, so
  // re-read the owner and only report a change that the read confirms.
  async function confirmOwnerAfterReassign() {
    const scope = ownerScope
    const previousId = ownerState.owner?.id ?? null
    const confirmed = await refreshOwner()
    const text = !confirmed
      ? 'The owner change was accepted, but the current owner could not be confirmed. Refresh the owner to check.'
      : !previousId
        ? 'Owner refreshed after the change.'
        : confirmed.id && confirmed.id !== previousId
          ? 'Owner change confirmed.'
          : 'The owner change was accepted, but the owner shown has not changed yet. Refresh the owner to check again.'
    setOwnerNotice({ scope, text })
  }

  function refreshOwnerManually() {
    setOwnerNotice(null)
    void refreshOwner()
  }

  const { analyticsByBotId } = useBotAnalytics(agentId, instanceUrl || null)
  const botAnalytics = analyticsByBotId[agentId] ?? {}
  const studioEnvironmentId = environmentId || envName
  const studioUrl = instanceUrl && studioEnvironmentId
    ? buildNativePortalLink('copilotStudio.agentRoot', { environmentId: studioEnvironmentId, botId: agentId }).href
    : null

  return (
    <div className="min-h-screen portal-surface">
      <div className="max-w-7xl mx-auto p-4 sm:p-6 flex flex-col gap-6">
        {/* Back */}
        <div>
          <Link
            href="/power-platform/copilot-studio"
            className="inline-flex items-center gap-1.5 text-sm text-(--portal-standard-muted) hover:text-(--portal-standard-text) transition"
          >
            <ArrowLeftIcon className="w-4 h-4" />
            All agents
          </Link>
        </div>

        {/* Agent header */}
        <PageHeader
          className="mb-0!"
          eyebrow="Copilot Studio agent"
          title={agentName}
          description={agentMeta?.description || undefined}
          scope={envName || undefined}
          icon={
            agentMeta?.iconbase64 ? (
              <Image
                src={`data:image/png;base64,${agentMeta.iconbase64}`}
                alt=""
                width={32}
                height={32}
                unoptimized
                className="h-8! w-8! rounded-md object-contain"
                style={agentMeta.accentcolor ? { backgroundColor: agentMeta.accentcolor } : undefined}
              />
            ) : CpuChipIcon
          }
          accent="teal"
          onRefresh={() => loadAnalytics(true)}
          refreshing={analyticsLoading}
          actions={
            <>
              <AgentGenerationBadge isCLIAgent={agentMeta?.isCLIAgent} variant="compact" />
              {agentMeta && (
                <>
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                      isActive
                        ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                        : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
                    }`}
                  >
                    {!stateKnown ? 'Status unknown' : isActive ? 'Active' : 'Inactive'}
                  </span>
                  {instanceUrl && stateKnown && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isActive}
                      aria-label="Toggle agent active state"
                      title={isActive ? 'Deactivate agent' : 'Activate agent'}
                      disabled={toggleSaving.active}
                      onClick={() => void toggleActive(!isActive)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-(--portal-standard-focus) dark:focus:ring-offset-slate-900 ${
                        isActive ? 'bg-emerald-500 dark:bg-emerald-600' : 'bg-(--portal-standard-border)/50'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                          isActive ? 'translate-x-[1.125rem]' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  )}
                  {toggleSaving.active && (
                    <span role="status" className="text-[11px] text-(--portal-standard-muted)">Saving…</span>
                  )}
                  {toggleError.active && !toggleSaving.active && (
                    <span role="alert" className="text-[11px] text-(--portal-standard-danger-text)" title={toggleError.active}>
                      {toggleError.active.length > 60 ? toggleError.active.slice(0, 60) + '…' : toggleError.active}
                    </span>
                  )}
                </>
              )}
            </>
          }
        />

        {/* Agent actions */}
        <div className="portal-card border rounded-2xl p-4 sm:p-5 flex flex-col gap-3">
          {instanceUrl && (
            <AgentOwnerSummary state={ownerState} notice={visibleOwnerNotice} onRefresh={refreshOwnerManually} />
          )}
          <div className="flex flex-wrap gap-2">
            {studioUrl && (
              <a
                href={studioUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 transition text-(--portal-standard-muted)"
              >
                Open in Copilot Studio
                <ArrowTopRightOnSquareIcon aria-hidden="true" className="w-3.5 h-3.5" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
            {environmentId && (
              <button
                type="button"
                onClick={() => setShowReassign(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 transition text-(--portal-standard-muted)"
              >
                <ArrowsRightLeftIcon aria-hidden="true" className="w-3.5 h-3.5" />
                Reassign Owner
              </button>
            )}
            {agentMeta?.isCLIAgent === false && instanceUrl && environmentId && (
              <button
                type="button"
                onClick={() => setShowMigrationPrep(true)}
                title="Prepare this Classic agent for migration to a modern CLI-authored agent"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border border-(--portal-standard-info-text)/30 bg-(--portal-standard-info-bg) hover:bg-(--portal-standard-info-bg) transition text-(--portal-standard-info-text)"
              >
                <ArrowUpCircleIcon aria-hidden="true" className="w-3.5 h-3.5" />
                Prepare migration
              </button>
            )}
            <label
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 transition text-(--portal-standard-muted) cursor-pointer select-none"
              title="Show or hide Copilot Studio test-pane sessions (isDesignMode=true)"
            >
              <input
                type="checkbox"
                checked={includeTests}
                onChange={(e) => setIncludeTests(e.target.checked)}
                disabled={analyticsLoading}
                className="h-3.5 w-3.5 rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus) cursor-pointer disabled:cursor-not-allowed"
              />
              <BeakerIcon aria-hidden="true" className="w-3.5 h-3.5" />
              Include tests
            </label>
            {instanceUrl && (
              <button
                type="button"
                onClick={() => void handleDeleteAgent()}
                disabled={deleteLoading}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border transition ${
                  deleteLoading
                    ? 'opacity-60 cursor-not-allowed border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text)'
                    : 'border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg)'
                }`}
                title="Delete this agent permanently"
              >
                <TrashIcon aria-hidden="true" className={`w-3.5 h-3.5 ${deleteLoading ? 'animate-pulse' : ''}`} />
                {deleteLoading ? 'Deleting…' : 'Delete agent'}
              </button>
            )}
          </div>
        </div>

        {/* Delete error */}
        {deleteError && (
          <div role="alert" className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-3 text-sm text-(--portal-standard-danger-text)">
            {deleteError}
          </div>
        )}

        {/* Agent Properties — IT admin security/config overview */}
        {agentMeta && (
          <div className="portal-card border rounded-2xl p-5 sm:p-6 space-y-5">
            <h2 className="text-base font-semibold text-(--portal-standard-text) uppercase tracking-wider">Agent Properties</h2>

            {agentMeta.dataverseEnriched === false && (
              <div role="status" className="portal-severity-surface portal-severity-warning p-3 text-xs">
                The Dataverse record for this agent could not be read, so status, authentication, access control, and publishing details are unavailable.
                Your account may need a security role in this environment.
              </div>
            )}

            {environmentId && (
              <AgentQuarantineControl
                key={`${environmentId}:${instanceUrl}:${agentId}`}
                botId={agentId}
                environmentId={environmentId}
                agentName={agentName}
                environmentName={envName}
              />
            )}

            {/* Admin toggles — settings that can be flipped via API */}
            {(() => {
              const showAuthTrigger =
                !!instanceUrl &&
                agentMeta.authenticationmode !== null &&
                agentMeta.authenticationmode !== 1 &&
                agentMeta.authenticationtrigger !== null
              if (!showAuthTrigger) return null
              return (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-3 p-3 rounded-xl border border-(--portal-standard-border) bg-(--portal-standard-surface)">
                  {showAuthTrigger && (
                    <ToggleSetting
                      label="Always require sign-in"
                      description="Triggers authentication at the start of every conversation (vs. only when needed)."
                      checked={agentMeta.authenticationtrigger === 1}
                      onChange={(v) => void toggleAuthTrigger(v)}
                      saving={toggleSaving.authTrigger}
                      error={toggleError.authTrigger}
                    />
                  )}
                </div>
              )
            })()}

            {/* Published channels */}
            {agentMeta.channels && agentMeta.channels.length > 0 && (
              <div>
                <div className="text-xs text-(--portal-standard-muted) mb-2">Published channels</div>
                <div className="flex flex-wrap gap-1.5">
                  {agentMeta.channels.map((ch) => (
                    <span key={ch} className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${channelBadgeClass(ch)}`}>
                      {ch}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {environmentId && (
              <Link className="portal-btn portal-btn-secondary" prefetch={false}
                href={{ pathname: '/power-platform/inventory-reports', query: {
                  report: 'agents-channel-inventory', asset: agentId, environmentId,
                } }}>
                Review this agent&apos;s publishing inventory
              </Link>
            )}

            <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-8 gap-y-4">

              {/* Environment */}
              {envName && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Environment</dt>
                  <dd className="text-sm text-(--portal-standard-text)">{envName}</dd>
                </div>
              )}

              {agentMeta.isCLIAgent != null && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Agent generation</dt>
                  <dd className="text-sm text-(--portal-standard-text)">
                    <AgentGenerationBadge isCLIAgent={agentMeta.isCLIAgent} />
                  </dd>
                </div>
              )}

              {agentMeta.orchestration && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Orchestration</dt>
                  <dd>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${orchestrationBadgeClass(agentMeta.orchestration)}`}>
                      {agentMeta.orchestration}
                    </span>
                  </dd>
                </div>
              )}

              {/* Provisioning status */}
              <div>
                <dt className="text-xs text-(--portal-standard-muted) mb-1">Provisioning</dt>
                <dd>
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${statusCodeBadgeClass(agentMeta.statuscode)}`}>
                    {translateBotStatusCode(agentMeta.statuscode)}
                  </span>
                </dd>
              </div>

              {/* AI Model */}
              {agentMeta.aiModel && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">AI model</dt>
                  <dd className="text-sm text-(--portal-standard-text) font-mono">{agentMeta.aiModel}</dd>
                </div>
              )}

              {/* Created In (authoring tool) */}
              {agentMeta.createdIn && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Created In</dt>
                  <dd className="text-sm text-(--portal-standard-text)">{agentMeta.createdIn}</dd>
                </div>
              )}

              {/* Solution type */}
              {agentMeta.ismanaged !== null && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Solution</dt>
                  <dd>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                      agentMeta.ismanaged
                        ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
                        : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
                    }`}>
                      {agentMeta.ismanaged ? 'Managed' : 'Unmanaged'}
                    </span>
                  </dd>
                </div>
              )}

              {/* Component state */}
              {agentMeta.componentstate !== null && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Component state</dt>
                  <dd>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${componentStateBadgeClass(agentMeta.componentstate)}`}>
                      {translateComponentState(agentMeta.componentstate)}
                    </span>
                  </dd>
                </div>
              )}

              {/* Primary language */}
              {agentMeta.language !== null && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Primary language</dt>
                  <dd className="text-sm text-(--portal-standard-text)">
                    {translateLanguage(agentMeta.language) || String(agentMeta.language)}
                  </dd>
                </div>
              )}

              {/* Auth mode */}
              {agentMeta.authenticationmode !== null && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Authentication</dt>
                  <dd>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${authModeBadgeClass(agentMeta.authenticationmode)}`}>
                      {translateAuthMode(agentMeta.authenticationmode)}
                    </span>
                  </dd>
                </div>
              )}

              {/* Auth trigger */}
              {agentMeta.authenticationtrigger !== null && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Auth trigger</dt>
                  <dd className="text-sm text-(--portal-standard-text)">
                    {translateAuthTrigger(agentMeta.authenticationtrigger)}
                  </dd>
                </div>
              )}

              {/* Access control */}
              {agentMeta.accesscontrolpolicy !== null && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Access Control</dt>
                  <dd>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${accessControlBadgeClass(agentMeta.accesscontrolpolicy)}`}>
                      {translateAccessControl(agentMeta.accesscontrolpolicy)}
                    </span>
                  </dd>
                </div>
              )}

              {/* Created */}
              {agentMeta.createdon && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Created</dt>
                  <dd className="text-sm text-(--portal-standard-text)">{formatDate(agentMeta.createdon)}</dd>
                </div>
              )}

              {/* Last published */}
              {agentMeta.publishedon && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Last published</dt>
                  <dd className="text-sm text-(--portal-standard-text)">{formatDate(agentMeta.publishedon)}</dd>
                </div>
              )}

              {/* Last modified (an inventory fallback when the Dataverse record is unread, so hidden then) */}
              {agentMeta.modifiedon && agentMeta.dataverseEnriched !== false && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Last Modified</dt>
                  <dd className="text-sm text-(--portal-standard-text)">{formatDate(agentMeta.modifiedon)}</dd>
                </div>
              )}

              {/* Schema name */}
              {agentMeta.schemaname && (
                <div>
                  <dt className="text-xs text-(--portal-standard-muted) mb-1">Schema Name</dt>
                  <dd className="text-sm text-(--portal-standard-text) font-mono break-all">{agentMeta.schemaname}</dd>
                </div>
              )}

            </dl>

            {/* Supported languages (multi-language agents) */}
            {agentMeta.supportedlanguages && agentMeta.supportedlanguages.split(',').length > 1 && (
              <div className="pt-4 border-t border-(--portal-standard-border)">
                <div className="text-xs text-(--portal-standard-muted) mb-2">Supported languages</div>
                <div className="flex flex-wrap gap-1.5">
                  {agentMeta.supportedlanguages.split(',').map((lcid) => {
                    const n = parseInt(lcid.trim(), 10)
                    return (
                      <span key={lcid} className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-(--portal-standard-surface) text-(--portal-standard-muted)">
                        {isNaN(n) ? lcid.trim() : (translateLanguage(n) || String(n))}
                      </span>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Authorized security groups — show only when access policy = group membership */}
            {agentMeta.authorizedsecuritygroupids && (
              <div className="pt-4 border-t border-(--portal-standard-border)">
                <dt className="text-xs text-(--portal-standard-muted) mb-1">Authorized security groups</dt>
                <dd className="text-xs font-mono text-(--portal-standard-muted) break-all">
                  {agentMeta.authorizedsecuritygroupids}
                </dd>
              </div>
            )}

            {/* Inventory-only fields from microsoft.copilotstudio/agents */}
            <section aria-labelledby="agent-inventory-heading" className="pt-4 border-t border-(--portal-standard-border)">
              <h3 id="agent-inventory-heading" className="text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wider mb-3">
                Inventory
              </h3>
              <AgentInventoryDetails agent={agentMeta} />
            </section>

            {/* Identity & Solution — Entra IDs + owner + solution for IT admin reference */}
            {(agentMeta.entraAgentId || agentMeta.entraAppId || agentMeta.entraAgentBlueprintId || agentMeta.ownerId || agentMeta.solutionid) && (
              <div className="pt-4 border-t border-(--portal-standard-border)">
                <div className="text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wider mb-3">Identity &amp; Solution</div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 text-xs">
                  {agentMeta.entraAgentId && (
                    <div>
                      <dt className="text-(--portal-standard-muted) mb-0.5">Entra agent identity ID</dt>
                      <dd className="font-mono text-(--portal-standard-muted) truncate" title={agentMeta.entraAgentId}>{agentMeta.entraAgentId}</dd>
                    </div>
                  )}
                  {agentMeta.entraAgentBlueprintId && (
                    <div>
                      <dt className="text-(--portal-standard-muted) mb-0.5">Agent blueprint ID</dt>
                      <dd className="font-mono text-(--portal-standard-muted) truncate" title={agentMeta.entraAgentBlueprintId}>{agentMeta.entraAgentBlueprintId}</dd>
                    </div>
                  )}
                  {agentMeta.entraAppId && (
                    <div>
                      <dt className="text-(--portal-standard-muted) mb-0.5 flex items-center gap-1.5">
                        Entra App ID
                        <span className="inline-block text-[10px] font-semibold px-1.5 py-px rounded bg-amber-900/50 text-(--portal-standard-warning-text) border border-(--portal-standard-warning-text)/40 uppercase tracking-wide">Legacy</span>
                      </dt>
                      <dd className="font-mono text-(--portal-standard-muted) truncate" title={agentMeta.entraAppId}>{agentMeta.entraAppId}</dd>
                    </div>
                  )}
                  {(agentMeta.ownerId || ownerState.status === 'ready') && (
                    <div>
                      <dt className="text-(--portal-standard-muted) mb-0.5">Owner</dt>
                      <dd className="truncate" title={identityOwnerName}>
                        {environmentId ? (
                          <button
                            type="button"
                            onClick={() => setShowReassign(true)}
                            className="text-(--portal-standard-info-text) underline truncate text-left"
                          >
                            {identityOwnerName}
                          </button>
                        ) : (
                          <span className="text-(--portal-standard-muted)">{identityOwnerName}</span>
                        )}
                      </dd>
                    </div>
                  )}
                  {agentMeta.solutionid && (
                    <div>
                      <dt className="text-(--portal-standard-muted) mb-0.5">Solution ID</dt>
                      <dd className="font-mono text-(--portal-standard-muted) truncate" title={agentMeta.solutionid}>{agentMeta.solutionid}</dd>
                    </div>
                  )}
                </dl>
              </div>
            )}
          </div>
        )}

        {agentMeta && instanceUrl && (
          <HarnessUpgradeReadiness
            key={`${instanceUrl}:${agentId}`}
            agent={{
              botid: agentId,
              instanceUrl,
              harness: agentMeta.harness,
              harnessDerived: agentMeta.harnessDerived,
              isCLIAgent: agentMeta.isCLIAgent,
              distinctConnectors: agentMeta.distinctConnectors,
            }}
          />
        )}

        {/* Tabs */}
        <div className="border-b border-(--portal-standard-border)">          <div className="flex gap-0 -mb-px flex-wrap">
            {(['analytics', 'components', 'transcripts', 'telemetry', 'analyzer', 'settings'] as Tab[]).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`px-5 py-2.5 text-sm font-medium border-b-2 transition ${
                  tab === t
                    ? 'border-(--portal-standard-info-text) text-(--portal-standard-info-text) dark:border-sky-400'
                    : 'border-transparent text-(--portal-standard-muted) hover:text-(--portal-standard-text)'
                }`}
              >
                {TAB_LABELS[t]}
                {t === 'transcripts' && analyticsState.transcriptCount > 0
                  ? ` (${analyticsState.transcriptCount}${analyticsState.cappedAt500 ? '+' : ''})`
                  : ''}
              </button>
            ))}
          </div>
        </div>

        {/* Tab content */}
        {tab === 'analytics' && (
          <div className="flex flex-col gap-6">
            <AgentAnalyticsPanel
              analytics={analyticsState.analytics}
              recommendations={analyticsState.recommendations}
              loading={analyticsLoading}
              error={analyticsError}
              capped={analyticsState.cappedAt500}
              sampling={analyticsState.sampling}
              retention={analyticsState.retention}
              windowDays={30}
            />
            {instanceUrl && (
              <div className="portal-card border rounded-2xl p-5 sm:p-6">
                <h2 className="text-base font-semibold text-(--portal-standard-text) uppercase tracking-wider mb-4">Dataverse Analytics</h2>
                <BotAnalyticsPanel
                  botId={agentId}
                  analytics={botAnalytics}
                  resolvedInstanceUrl={instanceUrl || null}
                />
              </div>
            )}
          </div>
        )}
        {tab === 'components' && instanceUrl && (
          <AgentComponentsPanel instanceUrl={instanceUrl} botId={agentId} />
        )}
        {tab === 'components' && !instanceUrl && (
          <div className="text-sm text-(--portal-standard-muted) py-10 text-center">
            No instance URL available — cannot load components.
          </div>
        )}
        {tab === 'transcripts' && instanceUrl && (
          <TranscriptsPanel
            botId={agentId}
            botName={agentName}
            instanceUrl={instanceUrl}
            orchestration={agentMeta?.orchestration ?? null}
            authenticationMode={agentMeta?.authenticationmode != null ? String(agentMeta.authenticationmode) : null}
          />
        )}
        {tab === 'transcripts' && !instanceUrl && (
          <div className="text-sm text-(--portal-standard-muted) py-10 text-center">
            No instance URL available — cannot load transcripts.
          </div>
        )}
        {tab === 'telemetry' && (
          <div className="flex flex-col gap-4">
            <div className="flex justify-end">
              <Link
                href={`/power-platform/copilot-studio/dashboard?botId=${encodeURIComponent(agentId)}&environmentId=${encodeURIComponent(environmentId)}&agentName=${encodeURIComponent(agentName)}`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-(--portal-standard-info-text) hover:underline"
              >
                View full Application Insights dashboard for this agent
                <ArrowTopRightOnSquareIcon className="w-3.5 h-3.5" />
              </Link>
            </div>
            <AppInsightsTelemetryPanel
              botId={agentId}
              environmentId={environmentId || null}
            />
          </div>
        )}
        {tab === 'analyzer' && instanceUrl && (
          <AgentAnalyzerPanel
            instanceUrl={instanceUrl}
            botId={agentId}
            botName={agentName}
            orchestration={agentMeta?.orchestration ?? null}
            authenticationMode={agentMeta?.authenticationmode != null ? String(agentMeta.authenticationmode) : null}
          />
        )}
        {tab === 'analyzer' && !instanceUrl && (
          <div className="text-sm text-(--portal-standard-muted) py-10 text-center">
            No instance URL available &mdash; cannot run analyzer.
          </div>
        )}
        {tab === 'settings' && (
          <div className="flex flex-col gap-6">
            {/* Loading state */}
            {(botConfigLoading || settingsCompLoading) && (
              <div className="flex flex-col gap-3">
                <div className="h-6 w-40 animate-pulse rounded bg-(--portal-standard-surface)" />
                <div className="h-32 animate-pulse rounded bg-(--portal-standard-surface)" />
              </div>
            )}

            {/* Configuration error */}
            {botConfigError && (
              <div role="alert" className="rounded-xl border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-4 text-sm text-(--portal-standard-warning-text)">
                <p className="font-semibold">Configuration unavailable</p>
                <p className="mt-1 opacity-80">{botConfigError}</p>
              </div>
            )}

            {settingsCompError && (
              <div role="alert" className="rounded-xl border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-4 text-sm text-(--portal-standard-warning-text)">
                <p className="font-semibold">Instructions unavailable</p>
                <p className="mt-1 opacity-80">{settingsCompError}</p>
              </div>
            )}

            {/* Bot Configuration */}
            {!botConfigLoading && botConfig && (
              <div className="portal-card border rounded-2xl p-5 sm:p-6">
                <BotConfigurationPanel configuration={botConfig} />
              </div>
            )}

            {/* GPT Instructions — extracted from components */}
            {!settingsCompLoading && settingsComponents.length > 0 && (() => {
              const instructionItems = settingsComponents.flatMap((comp, idx) => {
                const content = comp.data || comp.content
                if (!content) return []
                const metadata = parseGptMetadata(content)
                if (!metadata) return []
                return [{
                  key: comp.botcomponentid || `${comp.name || 'comp'}-${idx}`,
                  name: comp.name || `Component ${idx + 1}`,
                  metadata,
                }]
              })

              if (instructionItems.length === 0) return null

              const INSTRUCTION_KEYS = new Set([
                'instructions', 'systemPrompt', 'systemInstruction', 'userInstruction',
                'description', 'task', 'goal', 'conversationStarters',
                'modelnamehint', 'modeldisplayname', 'modelname', 'model',
                'languagemodel', 'deploymentname',
              ])

              return (
                <div className="portal-card border rounded-2xl p-5 sm:p-6 space-y-4">
                  <h3 className="text-sm font-semibold text-(--portal-standard-text) uppercase tracking-wider">Instructions &amp; GPT Settings</h3>
                  {instructionItems.map((item) => {
                    const entries = Object.entries(item.metadata)
                    const instructionEntries = entries.filter(([k]) => INSTRUCTION_KEYS.has(k) || k.toLowerCase().includes('instruction') || k.toLowerCase().includes('prompt'))
                    const otherEntries = entries.filter(([k]) => !INSTRUCTION_KEYS.has(k) && !k.toLowerCase().includes('instruction') && !k.toLowerCase().includes('prompt'))

                    // Keys whose value is meaningful natural-language prompt text worth analyzing
                    const ANALYZABLE_KEYS = new Set(['instructions', 'systemPrompt', 'systemInstruction', 'userInstruction', 'description', 'task', 'goal'])
                    const isAnalyzable = (k: string, v: unknown): v is string =>
                      typeof v === 'string' &&
                      v.trim().length >= 40 &&
                      (ANALYZABLE_KEYS.has(k) || k.toLowerCase().includes('instruction') || k.toLowerCase().includes('prompt'))

                    // Pick a model name from the metadata to give the reviewer context
                    const modelLookup = (k: string) => {
                      const v = item.metadata[k]
                      return typeof v === 'string' ? v : undefined
                    }
                    const modelName = modelLookup('modeldisplayname')
                      ?? modelLookup('modelname')
                      ?? modelLookup('modelnamehint')
                      ?? modelLookup('languagemodel')
                      ?? modelLookup('deploymentname')

                    return (
                      <div key={item.key} className="border border-(--portal-standard-border) rounded-xl overflow-hidden">
                        <div className="bg-(--portal-standard-surface) px-4 py-2.5 border-b border-(--portal-standard-border)">
                          <span className="text-sm font-semibold text-(--portal-standard-text)">{item.name}</span>
                        </div>
                        <div className="p-4 space-y-4">
                          {instructionEntries.map(([key, value]) => (
                            <div key={key}>
                              <div className="text-sm font-semibold text-(--portal-standard-muted) uppercase tracking-wide mb-2">
                                {translateYamlKey(key)}
                              </div>
                              {isAnalyzable(key, value) && (
                                <InstructionsAnalysisPanel
                                  instructions={value}
                                  agentName={agentName}
                                  modelName={modelName}
                                  fieldLabel={translateYamlKey(key)}
                                />
                              )}
                              <pre className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-(--portal-standard-text) bg-white dark:bg-(--portal-standard-panel)/70 border border-(--portal-standard-border) rounded-lg p-4 font-sans max-h-96 overflow-y-auto">
                                {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
                              </pre>
                            </div>
                          ))}
                          {otherEntries.length > 0 && (
                            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
                              {otherEntries.map(([key, value]) => (
                                <div key={key}>
                                  <dt className="text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wide mb-1">{translateYamlKey(key)}</dt>
                                  <dd className="text-(--portal-standard-text) font-mono text-sm break-all">
                                    {typeof value === 'string' ? value : JSON.stringify(value)}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )
            })()}

            {/* No settings available */}
            {!botConfigLoading && !settingsCompLoading && !botConfig && settingsComponents.filter((c) => {
              const content = c.data || c.content
              return content && parseGptMetadata(content)
            }).length === 0 && !botConfigError && !settingsCompError && (
              <div className="text-center py-16 text-(--portal-standard-muted)">
                <span className="text-4xl">⚙️</span>
                <p className="mt-3 text-sm font-medium">No configuration or instructions found for this agent.</p>
                <p className="mt-1 text-xs opacity-70">This agent may use classic orchestration or have no GPT configuration.</p>
              </div>
            )}

            {/* App Insights Configuration */}
            {environmentId && (
              <div className="portal-card border rounded-2xl p-5 sm:p-6 space-y-5">
                <div className="flex items-center gap-2">
                  <BeakerIcon className="w-4 h-4 text-(--portal-standard-info-text)" />
                  <h3 className="text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wider">App Insights configuration</h3>
                </div>

                {aiConfigLoading && (
                  <div className="flex items-center gap-2 text-sm text-(--portal-standard-muted)">
                    <span className="inline-block w-4 h-4 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin" />
                    Loading…
                  </div>
                )}

                {aiConfigError && (
                  <div className="rounded-xl border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-4 text-sm text-(--portal-standard-warning-text)">
                    <p className="font-semibold">Could not load App Insights configuration</p>
                    <p className="mt-1 opacity-80 text-xs">{aiConfigError}</p>
                  </div>
                )}

                {!aiConfigLoading && !aiConfigError && aiConfig && (
                  <div className="space-y-5">
                    {/* Resolved Application Insights resource */}
                    {aiConfig.appInsightsConnectionString?.trim() && (
                      <div className="rounded-xl border border-(--portal-standard-border) bg-(--portal-standard-surface) p-4">
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <label className="text-xs font-medium text-(--portal-standard-text)">
                            Application Insights Resource
                          </label>
                          {aiResource && (
                            <a
                              href={buildNativePortalLink('azure.resource', { armResourceId: aiResource.id }).href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-(--portal-standard-info-text) hover:underline"
                            >
                              Open in Azure Portal
                              <ArrowTopRightOnSquareIcon className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        {aiResource ? (
                          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
                            <div>
                              <dt className="text-(--portal-standard-muted)">Name</dt>
                              <dd className="text-(--portal-standard-text) font-medium font-mono break-all">{aiResource.name}</dd>
                            </div>
                            <div>
                              <dt className="text-(--portal-standard-muted)">Resource group</dt>
                              <dd className="text-(--portal-standard-text) font-mono break-all">{aiResource.resourceGroup}</dd>
                            </div>
                            <div>
                              <dt className="text-(--portal-standard-muted)">Subscription</dt>
                              <dd className="text-(--portal-standard-text) font-mono break-all">{aiResource.subscriptionId}</dd>
                            </div>
                            <div>
                              <dt className="text-(--portal-standard-muted)">Application ID</dt>
                              <dd className="text-(--portal-standard-text) font-mono break-all">{aiResource.appId}</dd>
                            </div>
                          </dl>
                        ) : (
                          <p className="text-xs text-(--portal-standard-muted)">
                            {aiResourceError
                              ? `Could not resolve the Application Insights resource in Azure: ${aiResourceError}`
                              : 'Resolving the Application Insights resource in Azure…'}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Connection string */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-(--portal-standard-text)">
                        Connection String
                      </label>
                      <textarea
                        aria-label="Connection string"
                        rows={3}
                        value={aiConfig.appInsightsConnectionString}
                        onChange={(e) => {
                          setAiConfig((prev) => prev ? { ...prev, appInsightsConnectionString: e.target.value } : prev)
                          setAiConfigSaved(false)
                        }}
                        disabled={aiConfigSaving}
                        placeholder="InstrumentationKey=00000000-...;IngestionEndpoint=https://..."
                        className="w-full rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-xs text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) font-mono focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) resize-none disabled:opacity-50"
                      />
                      {!aiConfig.appInsightsConnectionString?.trim() && (
                        <p className="text-xs text-(--portal-standard-warning-text) flex items-center gap-1">
                          <ExclamationTriangleIcon className="w-3.5 h-3.5" />
                          No connection string — App Insights telemetry is disabled for this agent.
                        </p>
                      )}
                    </div>

                    {/* Toggles */}
                    <div className="flex flex-col gap-3">
                      <p className="text-xs font-medium text-(--portal-standard-text)">What to send to App Insights</p>
                      {([
                        { key: 'includeActivities' as const, label: 'Include activities', desc: 'Conversation turn-by-turn activity logs (messages, events, intents).' },
                        { key: 'includeActions' as const, label: 'Include actions', desc: 'Action execution telemetry (Power Fx, connectors, HTTP calls).' },
                        { key: 'includeSensitiveInformation' as const, label: 'Include sensitive information', desc: 'Full message content and variable values. Only enable if App Insights is appropriately secured.' },
                      ] as const).map(({ key, label, desc }) => (
                        <label key={key} className={`flex items-start gap-3 cursor-pointer ${aiConfigSaving || !aiConfig.appInsightsConnectionString?.trim() ? 'opacity-50' : ''}`}>
                          <input
                            type="checkbox"
                            checked={!!aiConfig[key]}
                            onChange={(e) => {
                              setAiConfig((prev) => prev ? { ...prev, [key]: e.target.checked } : prev)
                              setAiConfigSaved(false)
                            }}
                            disabled={aiConfigSaving || !aiConfig.appInsightsConnectionString?.trim()}
                            className="mt-0.5 h-4 w-4 rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus) cursor-pointer"
                          />
                          <div>
                            <div className="text-sm font-medium text-(--portal-standard-text)">{label}</div>
                            <div className="text-xs text-(--portal-standard-muted) mt-0.5">{desc}</div>
                          </div>
                        </label>
                      ))}
                    </div>

                    {/* Save row */}
                    <div className="flex items-center gap-3 pt-1">
                      <button
                        onClick={() => void saveAiConfig()}
                        disabled={aiConfigSaving}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) text-white disabled:opacity-50 transition-colors"
                      >
                        {aiConfigSaving && <span className="inline-block w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />}
                        {aiConfigSaving ? 'Saving…' : 'Save'}
                      </button>
                      {aiConfigSaved && (
                        <span className="flex items-center gap-1 text-sm text-(--portal-standard-success-text)">
                          <CheckCircleIcon className="w-4 h-4" />
                          Saved
                        </span>
                      )}
                      {aiConfigSaveError && (
                        <span className="text-sm text-(--portal-standard-danger-text)">{aiConfigSaveError}</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* No instanceUrl */}
            {!instanceUrl && (
              <div className="text-sm text-(--portal-standard-muted) py-10 text-center">
                No instance URL available — cannot load settings.
              </div>
            )}
          </div>
        )}
      </div>

      {showReassign && (
        <ReassignOwnerModal
          isOpen={showReassign}
          agentName={agentName}
          botId={agentId}
          environmentId={environmentId}
          onClose={() => setShowReassign(false)}
          onSuccess={() => { void confirmOwnerAfterReassign() }}
        />
      )}

      {showMigrationPrep && (
        <MigrationPrepModal
          isOpen={showMigrationPrep}
          onClose={() => setShowMigrationPrep(false)}
          botId={agentId}
          agentDisplayName={agentName}
          schemaName={agentMeta?.schemaname ?? null}
          instanceUrl={instanceUrl}
          environmentId={environmentId}
        />
      )}
    </div>
  )
}
