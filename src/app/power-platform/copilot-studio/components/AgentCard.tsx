import { useState } from 'react'
import type { CopilotStudioAgent } from '@/types/agentAnalytics'
import type { ConnectorIconInfo } from '../CopilotStudioDashboard'
import AgentGenerationBadge from '@/components/AgentGenerationBadge'
import { formatCalendarDate } from '@/lib/time'
import {
  ChatBubbleLeftRightIcon,
  BeakerIcon,
  ExclamationTriangleIcon,
  CpuChipIcon,
  ShieldCheckIcon,
  LockClosedIcon,
  UserIcon,
} from '@heroicons/react/24/outline'

interface Props {
  agent: CopilotStudioAgent
  connectorIcons?: ConnectorIconInfo[]
  onAppInsights?: (e: React.MouseEvent) => void
}

function formatDate(iso: string | null) {
  if (!iso) return 'Never'
  return formatCalendarDate(iso, '—')
}

// Dataverse bot.authenticationmode enum
const AUTH_MODE: Record<number, string> = {
  0: 'Unspecified',
  1: 'No auth',
  2: 'Integrated',
  3: 'Entra ID (custom)',
  4: 'Generic OAuth2',
}

// Dataverse bot.accesscontrolpolicy enum
const ACCESS_POLICY: Record<number, string> = {
  0: 'Open to anyone',
  1: 'Copilot readers',
  2: 'Security groups',
  3: 'Multi-tenant',
}

function orchestrationLabel(agent: CopilotStudioAgent): string | null {
  return agent.orchestration ? `${agent.orchestration} orchestration` : null
}

function Sparkline({ data }: { data: number[] }) {
  const max = Math.max(...data, 1)
  const W = 120
  const H = 28
  const pad = 2
  const pts = data
    .map((v, i) => `${pad + (i / (data.length - 1)) * (W - pad * 2)},${H - pad - ((v / max) * (H - pad * 2))}`)
    .join(' ')
  const areaClose = ` ${W - pad},${H - pad} ${pad},${H - pad}`
  const hasActivity = data.some((v) => v > 0)
  const color = hasActivity ? 'rgba(16,185,129' : 'rgba(148,163,184'

  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="overflow-visible w-full" aria-hidden="true">
      {hasActivity && (
        <polyline
          points={`${pts}${areaClose}`}
          fill={`${color},0.12)`}
          stroke="none"
        />
      )}
      <polyline
        points={pts}
        fill="none"
        stroke={`${color},0.85)`}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ConnectorBadge({ icon }: { icon: ConnectorIconInfo }) {
  const [errored, setErrored] = useState(false)
  const letter = (icon.connectorName ?? '?').charAt(0).toUpperCase()
  if (!icon.iconUri || errored) {
    return (
      <span
        title={icon.connectorName}
        className="inline-flex items-center justify-center w-5 h-5 rounded bg-(--portal-standard-border)/50 text-(--portal-standard-muted) text-[9px] font-bold shrink-0"
      >
        {letter}
      </span>
    )
  }
  return (
    <img
      src={icon.iconUri}
      alt={icon.connectorName}
      title={icon.connectorName}
      className="w-5 h-5 rounded shrink-0 object-contain"
      onError={() => setErrored(true)}
    />
  )
}

export default function AgentCard({ agent, connectorIcons = [], onAppInsights }: Props) {
  const stateKnown = agent.statecode != null
  const isActive = agent.statecode === 0
  const orchestration = orchestrationLabel(agent)
  const authMode = agent.authenticationmode != null ? AUTH_MODE[agent.authenticationmode] : null
  const accessPolicy = agent.accesscontrolpolicy != null ? ACCESS_POLICY[agent.accesscontrolpolicy] : null
  const groupCount = agent.authorizedsecuritygroupids
    ? agent.authorizedsecuritygroupids.split(',').filter(Boolean).length
    : 0
  const hasMetadata =
    !!agent.aiModel || !!orchestration || !!authMode || !!accessPolicy || !!agent.ownerDisplayName

  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3 hover:shadow-md transition group h-full flex-1">
      {/* Header row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 flex-1 min-w-0">
          {agent.iconbase64 && (
            <div
              className="w-9 h-9 rounded-lg flex-shrink-0 overflow-hidden border border-(--portal-standard-border)"
              style={agent.accentcolor ? { backgroundColor: agent.accentcolor } : undefined}
            >
              <img
                src={`data:image/png;base64,${agent.iconbase64}`}
                alt=""
                className="w-full h-full object-contain"
              />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <h3 className="font-semibold text-(--portal-standard-text) dark:text-white text-sm leading-snug line-clamp-2 group-hover:text-(--portal-standard-info-text) transition">
              {agent.name}
            </h3>
          </div>
        </div>
        <div className="flex flex-col gap-1 items-end flex-shrink-0">
          <span
            className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-medium ${
              isActive
                ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
            }`}
          >
            {!stateKnown ? 'Status unknown' : isActive ? 'Active' : 'Inactive'}
          </span>
          {agent.isQuarantined && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-xs font-medium bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)">
              <ExclamationTriangleIcon className="w-3 h-3" />
              Quarantined
            </span>
          )}
        </div>
      </div>

      {agent.isCLIAgent != null && (
        <div>
          <AgentGenerationBadge isCLIAgent={agent.isCLIAgent} withSuffix />
        </div>
      )}

      {/* Description */}
      {agent.description && (
        <p className="text-xs text-(--portal-standard-muted) line-clamp-2">{agent.description}</p>
      )}

      {/* Published channels */}
      {agent.channels && agent.channels.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {agent.channels.slice(0, 3).map((ch) => (
            <span key={ch} className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)">
              {ch}
            </span>
          ))}
          {agent.channels.length > 3 && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-(--portal-standard-surface) text-(--portal-standard-muted)">
              +{agent.channels.length - 3}
            </span>
          )}
        </div>
      )}

      {/* 7-day sparkline; omitted rather than drawn flat when the transcripts could not be read */}
      {agent.transcriptsByDay && (
        <div className="flex flex-col gap-0.5">
          <Sparkline data={agent.transcriptsByDay} />
          <div className="flex justify-between text-[10px] text-(--portal-standard-muted)">
            <span>7 days ago</span>
            <span>Today</span>
          </div>
        </div>
      )}

      {/* Connector icons */}
      {connectorIcons.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {connectorIcons.slice(0, 8).map((c) => (
            <ConnectorBadge key={c.connectorId} icon={c} />
          ))}
          {connectorIcons.length > 8 && (
            <span className="text-[10px] text-(--portal-standard-muted)">
              +{connectorIcons.length - 8}
            </span>
          )}
        </div>
      )}

      {/* AI / security metadata */}
      {hasMetadata && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] text-(--portal-standard-muted) border-t border-(--portal-standard-border) pt-2">
          {agent.aiModel && (
            <div className="flex items-center gap-1 min-w-0" title={`AI model: ${agent.aiModel}`}>
              <CpuChipIcon className="w-3 h-3 shrink-0 text-(--portal-standard-info-text)" />
              <dt className="sr-only">Model</dt>
              <dd className="truncate">{agent.aiModel}</dd>
            </div>
          )}
          {orchestration && (
            <div className="flex items-center gap-1 min-w-0" title={`Orchestration: ${orchestration}`}>
              <BeakerIcon className="w-3 h-3 shrink-0 text-fuchsia-500" />
              <dt className="sr-only">Orchestration</dt>
              <dd className="truncate">{orchestration}</dd>
            </div>
          )}
          {authMode && (
            <div className="flex items-center gap-1 min-w-0" title={`Authentication: ${authMode}`}>
              <ShieldCheckIcon className="w-3 h-3 shrink-0 text-(--portal-standard-success-text)" />
              <dt className="sr-only">Authentication</dt>
              <dd className="truncate">{authMode}</dd>
            </div>
          )}
          {accessPolicy && (
            <div
              className="flex items-center gap-1 min-w-0"
              title={
                accessPolicy === 'Security groups' && groupCount > 0
                  ? `${accessPolicy} (${groupCount})`
                  : accessPolicy
              }
            >
              <LockClosedIcon className="w-3 h-3 shrink-0 text-(--portal-standard-warning-text)" />
              <dt className="sr-only">Access policy</dt>
              <dd className="truncate">
                {accessPolicy}
                {accessPolicy === 'Security groups' && groupCount > 0 ? ` (${groupCount})` : ''}
              </dd>
            </div>
          )}
          {agent.ownerDisplayName && (
            <div
              className="flex items-center gap-1 min-w-0 col-span-2"
              title={`Owner: ${agent.ownerDisplayName}${agent.ownerType === 'team' ? ' (team)' : ''}`}
            >
              <UserIcon className="w-3 h-3 shrink-0 text-(--portal-standard-muted)" />
              <dt className="sr-only">Owner</dt>
              <dd className="truncate">
                {agent.ownerDisplayName}
                {agent.ownerType === 'team' ? ' (team)' : ''}
              </dd>
            </div>
          )}
        </dl>
      )}

      {/* Footer */}
      <div className="mt-auto pt-2 border-t border-(--portal-standard-border) flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 text-xs text-(--portal-standard-muted)">
          <ChatBubbleLeftRightIcon className="w-3.5 h-3.5" />
          <span>
            {agent.transcriptCount30d == null
              ? 'Sessions unavailable'
              : agent.transcriptCount30d > 0
                ? `${agent.transcriptCount30d}${agent.transcriptCountTruncated ? '+' : ''} sessions · 30d`
                : 'No recent sessions'}
          </span>
        </div>
        <div className="flex items-center gap-2">
        {onAppInsights && (
          <button
            type="button"
            onClick={onAppInsights}
            title="Configure App Insights" aria-label={`Configure App Insights for ${agent.name}`}
            className="p-1 rounded-md hover:bg-(--portal-standard-info-bg) text-(--portal-standard-muted) hover:text-(--portal-standard-info-text) transition"
          >
            <BeakerIcon className="w-3.5 h-3.5" />
          </button>
        )}
        <div className="text-xs text-(--portal-standard-muted) truncate max-w-[120px]" title={agent.environmentDisplayName}>
          {agent.environmentDisplayName}
        </div>
        </div>
      </div>
      <div className="text-xs text-(--portal-standard-muted)">
        Modified {formatDate(agent.modifiedon)}
      </div>
    </div>
  )
}
