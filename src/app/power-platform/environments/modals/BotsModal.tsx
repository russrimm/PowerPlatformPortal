'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ClientDataTable } from '@/components/ui/client-data-table'
import type { DataTableColumn } from '@/components/ui/data-table'
import { fetcher } from '@/lib/apiClient'
import { formatAbsoluteDateTime } from '@/lib/time'
import type { BotsModalProps, Bot, QuarantineStatus } from './types/botTypes'
import { useQuarantineStatus } from './hooks/useQuarantineStatus'
import { summarizeQuarantine } from './utils/quarantineStatus'
import { useBotDelete } from './hooks/useBotDelete'
import { useInstanceUrl } from './hooks/useInstanceUrl'
import { useConnectionReferences } from './hooks/useConnectionReferences'
import { useBotAnalytics } from './hooks/useBotAnalytics'
import BotDetailPanel from './components/BotDetailPanel'
import type { CopilotStudioAgent } from '@/types/agentAnalytics'
import { ConnectorBadgeStrip, connectorDisplayNameFromSlug, connectorIconUriFromId, type ConnectorBadgeInfo } from '../utils/connectorBadges'
import AgentGenerationBadge from '@/components/AgentGenerationBadge'
import { extractConnectionRefLogicalNames } from './utils/botParsers'

function MiniSparkline({ data }: { data: number[] }) {
  const W = 56
  const H = 18
  const pad = 1
  const n = data.length
  const max = Math.max(...data, 1)
  const pts =
    n < 2
      ? ''
      : data
          .map(
            (v, i) =>
              `${pad + (i / (n - 1)) * (W - pad * 2)},${H - pad - (v / max) * (H - pad * 2)}`,
          )
          .join(' ')
  const hasActivity = data.some((v) => v > 0)
  const stroke = hasActivity ? '#10b981' : '#94a3b8'
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {pts && (
        <polyline
          points={pts}
          fill="none"
          stroke={stroke}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  )
}

function botStateLabel(b: Bot): string {
  return String(b['statecode@OData.Community.Display.V1.FormattedValue'] || b.statecode || '-')
}

function botStateText(b: Bot, quarantineStatuses: Record<string, QuarantineStatus>): string {
  const qStatus = b.botid ? quarantineStatuses[b.botid] : undefined
  if (qStatus && !qStatus.loading && qStatus.unknown) return `${botStateLabel(b)} (quarantine unknown)`
  return qStatus && !qStatus.loading && qStatus.isQuarantined ? 'Quarantined' : botStateLabel(b)
}

export default function BotsModal({
  isOpen,
  onClose,
  bots,
  title,
  error,
  environmentId,
  instanceUrl,
}: BotsModalProps) {
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null)
  const [transcriptsOpenForBotId, setTranscriptsOpenForBotId] = useState<string | null>(null)

  const { resolvedInstanceUrl } = useInstanceUrl(instanceUrl, environmentId)
  const { connectionRefMap, connectionRefLoading } = useConnectionReferences(resolvedInstanceUrl)
  const { analyticsByBotId } = useBotAnalytics(selectedBotId, resolvedInstanceUrl)
  const {
    quarantineStatuses,
    quarantineActionLoading,
    quarantineError,
    quarantineSuccess,
    consentBypassStatuses,
    consentBypassActionLoading,
    handleQuarantineAction,
    handleConsentBypassAction,
  } = useQuarantineStatus(bots, isOpen, environmentId, selectedBotId)
  const { deleteActionLoading, deleteError, deleteSuccess, deletedBotIds, handleDeleteBot } =
    useBotDelete(environmentId, (deletedId) => {
      if (selectedBotId === deletedId) setSelectedBotId(null)
    })

  const handleClose = () => {
    setSelectedBotId(null)
    onClose()
  }

  const getOwnerDisplay = (b: Bot): { text: string; id?: string } => {
    const ownerText =
      b.ownerid?.fullname || b['_ownerid_value@OData.Community.Display.V1.FormattedValue']
    if (ownerText) return { text: ownerText, id: b.ownerid?.systemuserid || b._ownerid_value }
    if (b._ownerid_value) return { text: b._ownerid_value, id: b._ownerid_value }
    return { text: '-' }
  }

  const visibleBots = bots.filter((bot) => !(bot.botid && deletedBotIds[bot.botid]))

  const connectorBadgesByBotId = useMemo(() => {
    const map = new Map<string, ConnectorBadgeInfo[]>()
    for (const bot of visibleBots) {
      if (!bot.botid) continue
      const seen = new Set<string>()
      const badges: ConnectorBadgeInfo[] = []

      for (const component of bot.components ?? []) {
        const refs = extractConnectionRefLogicalNames(component.content, component.data)
        for (const { logicalName, apiName } of refs) {
          const ref = connectionRefMap[logicalName]
          const connectorId = ref?.connectorid ?? apiName
          if (!connectorId) continue
          const key = connectorId.split('/').pop()?.toLowerCase() ?? connectorId.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          badges.push({
            id: key,
            displayName: ref?.displayname ?? connectorDisplayNameFromSlug(connectorId),
            iconUri: connectorIconUriFromId(connectorId),
          })
        }
      }

      map.set(bot.botid, badges)
    }
    return map
  }, [connectionRefMap, visibleBots])

  const [enrichedByBotId, setEnrichedByBotId] = useState<Map<string, CopilotStudioAgent>>(new Map())
  // Bound to the instance it describes, so a new instance reads as loading until it settles.
  const [enrichment, setEnrichment] = useState<{ instanceUrl: string; status: 'loaded' | 'failed' } | null>(null)
  const enrichmentStatus = enrichment && enrichment.instanceUrl === resolvedInstanceUrl ? enrichment.status : 'loading'

  useEffect(() => {
    if (!isOpen || !resolvedInstanceUrl) return
    let cancelled = false
    fetcher<{ agents?: CopilotStudioAgent[] }>(`/api/power-platform/copilot-studio/agents?instanceUrl=${encodeURIComponent(resolvedInstanceUrl)}`)
      .then((data) => {
        if (cancelled) return
        const map = new Map<string, CopilotStudioAgent>()
        for (const a of data.agents ?? []) {
          if (a.botid) map.set(a.botid, a)
        }
        setEnrichedByBotId(map)
        setEnrichment({ instanceUrl: resolvedInstanceUrl, status: 'loaded' })
      })
      .catch(() => {
        if (!cancelled) setEnrichment({ instanceUrl: resolvedInstanceUrl, status: 'failed' })
      })
    return () => { cancelled = true }
  }, [isOpen, resolvedInstanceUrl])

  // ── Summary stats (mirrors /power-platform/copilot-studio dashboard) ──
  const summary = useMemo(() => {
    const total = visibleBots.length
    const enriched = Array.from(enrichedByBotId.values())
    const active = enriched.filter((a) => a.statecode === 0).length
      || visibleBots.filter((b) => b.statecode === 0).length
    const conversations30d = enriched.reduce((s, a) => s + (a.transcriptCount30d ?? 0), 0)
    // Counts are null when the transcripts could not be read; zero would misstate that.
    const conversationsKnown = enriched.some((a) => a.transcriptCount30d != null)
    const quarantine = summarizeQuarantine(
      visibleBots.map((b) => b.botid).filter((id): id is string => Boolean(id)),
      quarantineStatuses,
    )

    // 7-day sparkline aggregated across all agents
    const bins = new Array(7).fill(0)
    for (const a of enriched) {
      if (Array.isArray(a.transcriptsByDay)) {
        a.transcriptsByDay.slice(-7).forEach((v, i) => { bins[i] += v ?? 0 })
      }
    }
    return { total, active, conversations30d, conversationsKnown, quarantine, sparkline: bins }
  }, [visibleBots, enrichedByBotId, quarantineStatuses])

  if (!isOpen) return null

  const botColumns: DataTableColumn<Bot>[] = [
    {
      key: 'name',
      header: 'Agent',
      sortable: true,
      sortValue: (b) => (b.name || '').toLowerCase(),
      exportValue: (b) => b.name ?? '',
      rowHeader: true,
      cell: (b) => (
        <span className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-(--portal-standard-text) wrap-anywhere">{b.name || '-'}</span>
          {b.botid && (
            <AgentGenerationBadge
              isCLIAgent={enrichedByBotId.get(b.botid)?.isCLIAgent}
              variant="compact"
            />
          )}
        </span>
      ),
    },
    {
      key: 'owner',
      header: 'Owner',
      sortable: true,
      sortValue: (b) => getOwnerDisplay(b).text.toLowerCase(),
      exportValue: (b) => getOwnerDisplay(b).text,
      cell: (b) => {
        const owner = getOwnerDisplay(b)
        return (
          <span
            className={
              owner.id && owner.text === owner.id
                ? 'font-mono text-xs text-(--portal-standard-text) wrap-anywhere'
                : 'text-(--portal-standard-text) wrap-anywhere'
            }
            title={
              owner.id && owner.id !== owner.text
                ? `${owner.text} (${owner.id})`
                : owner.text
            }
          >
            {owner.text}
          </span>
        )
      },
    },
    {
      key: 'connectors',
      header: 'Connectors',
      exportValue: (b) => (b.botid ? connectorBadgesByBotId.get(b.botid) ?? [] : []).map((badge) => badge.displayName).join('; '),
      cell: (b) => {
        const connectorBadges = b.botid ? connectorBadgesByBotId.get(b.botid) ?? [] : []
        if (connectorBadges.length > 0) return <ConnectorBadgeStrip connectors={connectorBadges} maxVisible={8} compact />
        return <span className="text-xs text-(--portal-standard-muted)">{connectionRefLoading ? 'Loading…' : '-'}</span>
      },
    },
    {
      key: 'activity',
      header: 'Activity · 7d',
      exportable: false,
      cell: (b) => {
        const series = b.botid ? enrichedByBotId.get(b.botid)?.transcriptsByDay : null
        if (!series || series.length === 0) {
          return <span className="text-xs text-(--portal-standard-muted)">—</span>
        }
        return <MiniSparkline data={series.slice(-7)} />
      },
    },
    {
      key: 'published',
      header: 'Published',
      sortable: true,
      sortValue: (b) => (b.publishedon ? new Date(b.publishedon).getTime() : null),
      exportValue: (b) => b.publishedon ?? b['publishedon@OData.Community.Display.V1.FormattedValue'] ?? '',
      className: 'whitespace-nowrap text-(--portal-standard-text)',
      cell: (b) => (b.publishedon
        ? formatAbsoluteDateTime(b.publishedon)
        : b['publishedon@OData.Community.Display.V1.FormattedValue'] || '-'),
    },
    {
      key: 'state',
      header: 'State',
      sortable: true,
      sortValue: (b) => botStateText(b, quarantineStatuses),
      exportValue: (b) => botStateText(b, quarantineStatuses),
      cell: (b) => {
        const qStatus = b.botid ? quarantineStatuses[b.botid] : undefined
        if (qStatus && !qStatus.loading && qStatus.isQuarantined && !qStatus.unknown) {
          return (
            <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)">
              <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-current" />
              Quarantined
            </span>
          )
        }
        return (
          <span className="inline-flex flex-col items-start gap-1">
            <span className="inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold bg-(--portal-standard-success-bg)/70 text-(--portal-standard-success-text)">
              {botStateLabel(b)}
            </span>
            {qStatus && !qStatus.loading && qStatus.unknown && (
              <span className="text-[11px] font-medium text-(--portal-standard-warning-text)">Quarantine status unknown</span>
            )}
          </span>
        )
      },
    },
  ]

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) handleClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="portal-surface portal-card border rounded-2xl shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="portal-header flex items-center justify-between px-5 py-3 border-b border-(--portal-standard-border)/40">
          <div className="flex items-center gap-3 min-w-0">
            <DialogTitle className="text-lg font-semibold text-(--portal-standard-text) dark:text-white tracking-tight truncate">
              {title}
            </DialogTitle>
            {summary.total > 0 && (
              <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium bg-(--portal-standard-surface) text-(--portal-standard-text)">
                {summary.total} agent{summary.total === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            onClick={handleClose}
            aria-label="Close"
          >
            Close
          </button>
        </div>

        {/* Deletion in-progress banner — shown at the top of the content area */}
        {deleteActionLoading && (
          <div className="flex items-center gap-3 px-5 py-2.5 bg-(--portal-standard-warning-bg) border-b border-(--portal-standard-warning-text)/30 text-(--portal-standard-warning-text) text-sm">
            <span className="inline-block w-4 h-4 border-2 border-(--portal-standard-warning-text) border-t-transparent rounded-full animate-spin shrink-0" />
            <span>Deleting agent… this may take a moment. Please wait.</span>
          </div>
        )}

        <div className="p-5 overflow-y-auto flex-1 space-y-5">
          {/* Summary metrics strip */}
          {!error && visibleBots.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <SummaryTile label="Total agents" value={summary.total} accent="sky" />
              <SummaryTile label="Active" value={summary.active} accent="emerald" />
              <SummaryTile
                label="Conversations · 30d"
                value={enrichmentStatus === 'loaded'
                  ? summary.conversationsKnown ? summary.conversations30d.toLocaleString() : 'Unavailable'
                  : enrichmentStatus === 'failed' ? 'Unavailable' : '…'}
                accent="violet"
                chart={enrichmentStatus === 'loaded' && summary.conversationsKnown ? <MiniSparkline data={summary.sparkline} /> : undefined}
              />
              <SummaryTile
                label="Quarantined"
                value={summary.quarantine.quarantined}
                accent={summary.quarantine.quarantined > 0 ? 'red' : 'slate'}
                note={quarantineSummaryNote(summary.quarantine)}
              />
            </div>
          )}

          {error ? (
            <div className="text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3">
              <div className="font-medium mb-1">Error loading agents</div>
              <div className="mb-1">{error}</div>
              <div className="text-xs opacity-80">
                Tip: Ensure the application user for this app exists in this environment and has a
                security role with read access to the Copilot (bot) table (e.g., System
                Administrator).
              </div>
            </div>
          ) : visibleBots.length === 0 ? (
            <div className="portal-card border rounded-xl p-8 text-center text-sm text-(--portal-standard-muted)">
              No agents found in this environment.
            </div>
          ) : (
            <div className="portal-card border rounded-xl overflow-hidden">
              <ClientDataTable<Bot>
                caption="Agents"
                columns={botColumns}
                rows={visibleBots}
                getRowKey={(b, i) => b.botid || String(i)}
                searchLabel="Search agents"
                searchPlaceholder="Search by agent name or owner..."
                searchValue={(b) => `${b.name || ''} ${getOwnerDisplay(b).text}`}
                exportFileName="agents"
                emptyMessage="No agents match your search."
                onRowClick={(b) => { if (b.botid) setSelectedBotId(selectedBotId === b.botid ? null : b.botid) }}
                expandable={{
                  rowLabel: (b) => b.name || 'agent',
                  getRowCanExpand: (b) => Boolean(b.botid),
                  expandedKeys: selectedBotId ? [selectedBotId] : [],
                  onExpandedChange: (keys) => setSelectedBotId(keys.find((key) => key !== selectedBotId) ?? null),
                  renderExpandedRow: (b) => (
                              <BotDetailPanel
                                bot={b}
                                analytics={b.botid ? analyticsByBotId[b.botid] : undefined}
                                enrichedAgent={b.botid ? enrichedByBotId.get(b.botid) ?? null : null}
                                resolvedInstanceUrl={resolvedInstanceUrl}
                                connectionRefMap={connectionRefMap}
                                connectionRefLoading={connectionRefLoading}
                                quarantineStatuses={quarantineStatuses}
                                quarantineActionLoading={quarantineActionLoading}
                                quarantineError={quarantineError}
                                quarantineSuccess={quarantineSuccess}
                                consentBypassStatuses={consentBypassStatuses}
                                consentBypassActionLoading={consentBypassActionLoading}
                                transcriptsOpen={transcriptsOpenForBotId === b.botid}
                                onTranscriptsToggle={() =>
                                  setTranscriptsOpenForBotId((prev) =>
                                    prev === b.botid ? null : b.botid ?? null,
                                  )
                                }
                                onQuarantineAction={handleQuarantineAction}
                                onConsentBypassAction={handleConsentBypassAction}
                                onDeleteBot={handleDeleteBot}
                                deleteActionLoading={deleteActionLoading}
                                deleteError={deleteError}
                                deleteSuccess={deleteSuccess}
                                environmentId={environmentId}
                              />
                  ),
                }}
              />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ─── Summary tile (top of modal) ────────────────────────────────────────────
type SummaryAccent = 'sky' | 'emerald' | 'violet' | 'red' | 'slate'

const SUMMARY_ACCENT_CLASSES: Record<SummaryAccent, string> = {
  sky: 'text-(--portal-standard-info-text)',
  emerald: 'text-(--portal-standard-success-text)',
  violet: 'text-portal-accent-violet-fg',
  red: 'text-(--portal-standard-danger-text)',
  slate: 'text-(--portal-standard-muted)',
}

function quarantineSummaryNote({ loading, unknown }: { loading: number, unknown: number }): string | undefined {
  const parts: string[] = []
  if (loading > 0) parts.push(`checking ${loading} more`)
  if (unknown > 0) parts.push(`${unknown} could not be checked`)
  return parts.length ? parts.join(' · ') : undefined
}

function SummaryTile({
  label,
  value,
  accent,
  chart,
  note,
}: {
  label: string
  value: string | number
  accent: SummaryAccent
  chart?: React.ReactNode
  note?: string
}) {
  return (
    <div className="portal-card border rounded-xl p-3 flex flex-col gap-1">
      <div className="text-[11px] font-medium uppercase tracking-wide text-(--portal-standard-muted)">
        {label}
      </div>
      <div className="flex items-end justify-between gap-2">
        <div className={`text-2xl font-bold ${SUMMARY_ACCENT_CLASSES[accent]}`}>{value}</div>
        {chart && <div className="shrink-0">{chart}</div>}
      </div>
      {note && <div className="text-[11px] text-(--portal-standard-warning-text)">{note}</div>}
    </div>
  )
}
