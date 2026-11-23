'use client'

import { format } from 'date-fns'
import { BoltIcon, TrashIcon } from '@heroicons/react/24/outline'
import { EmptyState } from '@/app/components/ui/EmptyState'
import { formatEnumLabel } from '@/lib/formatLabel'
import type { DesktopFlowListItem } from './DesktopFlowDetailsModal'
import type { Flow, FlowView } from '../types'
import { extractHttpEndpoints, getFlowDisplayName } from '../flowDefinition'
import { summarizeFlowTriggers } from '../flowTriggerSummary'
import type { ConnectorBadgeInfo } from '../../environments/utils/connectorBadges'
import FlowTriggerBadge from './FlowTriggerBadge'

interface FlowListProps {
  selectedEnvironment: string
  flowView: FlowView
  flows: Array<Flow | DesktopFlowListItem>
  filteredFlows: Flow[]
  filteredDesktopFlows: DesktopFlowListItem[]
  flowSearch: string
  flowsLoading: boolean
  flowsErrorMessage: string | null
  connectorCatalog?: Map<string, ConnectorBadgeInfo>
  onViewFlow: (flow: Flow) => void
  onViewDesktopFlow: (flow: DesktopFlowListItem) => void
  onDeleteFlow: (flow: Flow) => void
  onClearSearch?: () => void
  onCreateFlow?: () => void
}

export default function FlowList(props: FlowListProps) {
  if (!props.selectedEnvironment) return <EmptyState icon={BoltIcon} compact title="No environment selected" description="Choose an environment above to see its flows." />
  if (props.flowsLoading) return <FlowListSkeleton />
  if (props.flowsErrorMessage) return <FlowError message={props.flowsErrorMessage} />
  if (props.flows.length === 0) {
    const canCreate = props.flowView === 'cloud' && props.onCreateFlow
    return <EmptyState icon={BoltIcon} compact title={props.flowView === 'desktop' ? 'No desktop flows found' : 'No cloud flows found'} description={canCreate ? 'This environment has no cloud flows yet. Create one to get started.' : 'This environment has no flows of this type.'} action={canCreate ? { label: 'Create cloud flow', onClick: props.onCreateFlow as () => void } : undefined} />
  }
  if (props.flowView === 'desktop') return <DesktopFlowList {...props} />
  return <CloudFlowList {...props} />
}

function NoMatchingFlows({ onClearSearch }: { onClearSearch?: () => void }) {
  return <EmptyState compact title="No flows match your search" description="Try a different name or description." action={onClearSearch ? { label: 'Clear search', onClick: onClearSearch } : undefined} />
}

function FlowListSkeleton() {
  return <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">{[1, 2, 3, 4, 5].map(index => <div key={index} className="flex items-center gap-3 px-4 py-3 border-b border-(--portal-standard-border) last:border-b-0"><div className="w-2 h-2 rounded-full bg-(--portal-standard-border)/50 animate-pulse flex-shrink-0" /><div className="flex-1 min-w-0 space-y-1.5"><div className="h-4 w-1/2 bg-(--portal-standard-border)/50 animate-pulse rounded" /><div className="h-3 w-1/3 bg-(--portal-standard-border)/50 animate-pulse rounded" /></div><div className="hidden md:block h-3 w-24 bg-(--portal-standard-border)/50 animate-pulse rounded" /><div className="hidden sm:block h-5 w-24 bg-(--portal-standard-border)/50 animate-pulse rounded-full" /><div className="h-7 w-7 bg-(--portal-standard-border)/50 animate-pulse rounded" /></div>)}</div>
}

function FlowError({ message }: { message: string }) {
  return <div role="alert" className="p-4 border border-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) rounded-lg"><div className="flex items-center mb-2"><span className="font-bold">Error loading flows</span></div><div className="mt-2 whitespace-pre-wrap text-sm">{message}</div></div>
}

function DesktopFlowList(props: FlowListProps) {
  return <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">{props.filteredDesktopFlows.length === 0 ? <NoMatchingFlows onClearSearch={props.onClearSearch} /> : props.filteredDesktopFlows.map(flow => <button key={flow.workflowid || flow.name} type="button" onClick={() => props.onViewDesktopFlow(flow)} className="flex w-full items-center gap-3 px-4 py-3 text-left border-b border-(--portal-standard-border) last:border-b-0 hover:bg-(--portal-standard-border)/30 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-(--portal-standard-focus) transition-colors"><span className="flex-shrink-0 w-2 h-2 rounded-full bg-(--portal-standard-muted)" /><div className="flex-1 min-w-0"><span className="font-medium text-sm text-(--portal-standard-text) truncate block">{flow.name || 'Desktop Flow'}</span>{flow.workflowid && <span className="text-xs text-(--portal-standard-muted) font-mono truncate block">{flow.workflowid}</span>}</div><span className="flex-shrink-0 hidden sm:inline-flex items-center justify-center w-24 px-2 py-0.5 text-xs font-medium rounded-full bg-(--portal-standard-surface) text-(--portal-standard-text)">Desktop</span></button>)}</div>
}

function CloudFlowList(props: FlowListProps) {
  const frame = 'border border-(--portal-standard-border) rounded-lg overflow-hidden'
  if (props.filteredFlows.length === 0) return <NoMatchingFlows onClearSearch={props.onClearSearch} />
  return <div role="table" aria-label="Cloud flows" className={frame}><CloudFlowHeader /><div role="rowgroup">{props.filteredFlows.map(flow => <CloudFlowRow key={flow.workflowId || flow.name} flow={flow} connectorCatalog={props.connectorCatalog} onViewFlow={props.onViewFlow} onDeleteFlow={props.onDeleteFlow} />)}</div></div>
}

// Column widths and breakpoints mirror CloudFlowRow so headings stay aligned with their cells.
function CloudFlowHeader() {
  return <div role="rowgroup"><div role="row" className="portal-grid-header flex items-center gap-3 px-4 py-2"><div role="columnheader" className="flex-1 min-w-0 pl-5">Flow Name</div><div role="columnheader" className="flex-shrink-0 hidden sm:block w-44 min-w-0">Trigger</div><div role="columnheader" className="relative flex-shrink-0 hidden md:block w-20"><span className="sr-only">HTTP endpoints</span></div><div role="columnheader" className="relative flex-shrink-0 hidden lg:block w-28"><span className="sr-only">Last run</span></div><div role="columnheader" className="flex-shrink-0 hidden sm:block w-24 text-center">Status</div><div role="columnheader" className="relative flex-shrink-0 w-7"><span className="sr-only">Actions</span></div></div></div>
}

function CloudFlowRow({ flow, connectorCatalog, onViewFlow, onDeleteFlow }: { flow: Flow; connectorCatalog?: Map<string, ConnectorBadgeInfo>; onViewFlow: (flow: Flow) => void; onDeleteFlow: (flow: Flow) => void }) {
  const state = String(flow.properties?.state || flow.statusCode || flow.stateCode || 'Unknown')
  const isOn = state === 'Started' || state === 'Published'
  const isDraft = state === 'Draft'
  const isOff = state === 'Suspended' || state === 'Stopped'
  const endpoints = extractHttpEndpoints(flow)
  const triggers = summarizeFlowTriggers(flow, connectorCatalog)
  const flowDescription = (typeof flow.properties?.description === 'string' ? flow.properties.description : undefined) ?? flow.description
  const flowLastRunTime = typeof flow.properties?.flowLastRunTime === 'string' ? flow.properties.flowLastRunTime : undefined
  return <div role="row" tabIndex={0} onClick={() => onViewFlow(flow)} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onViewFlow(flow) } }} className="flex items-center gap-3 px-4 py-3 border-b border-(--portal-standard-border) last:border-b-0 hover:bg-(--portal-standard-border)/30 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-(--portal-standard-focus) cursor-pointer transition-colors"><div role="cell" className="flex flex-1 min-w-0 items-center gap-3"><span className={`flex-shrink-0 w-2 h-2 rounded-full ${isOn ? 'bg-(--portal-standard-success-text)' : isDraft ? 'bg-(--portal-standard-warning-text)' : isOff ? 'bg-(--portal-standard-danger-text)' : 'bg-(--portal-standard-muted)'}`} /><div className="flex-1 min-w-0"><span className="font-medium text-sm text-(--portal-standard-text) truncate block">{String(flow.properties?.displayName || flow.name || 'Unnamed Flow')}</span>{flowDescription ? <span className="text-xs text-(--portal-standard-muted) truncate block">{flowDescription}</span> : null}</div></div><div role="cell" className="flex-shrink-0 hidden sm:flex w-44 min-w-0"><FlowTriggerBadge summaries={triggers} /></div><div role="cell" className="flex-shrink-0 hidden md:block w-20">{endpoints.length > 0 && <span className="inline-flex w-full items-center justify-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)">{endpoints.length} HTTP</span>}</div><div role="cell" className="flex-shrink-0 hidden lg:block w-28 text-right text-xs text-(--portal-standard-muted) whitespace-nowrap">{flowLastRunTime ? (() => { try { return 'Run: ' + format(new Date(flowLastRunTime), 'PP') } catch { return '' } })() : null}</div><div role="cell" className="flex-shrink-0 hidden sm:flex w-24 justify-center"><span className={`inline-flex w-full items-center justify-center px-2 py-0.5 text-xs font-medium rounded-full text-center ${isOn ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)' : isDraft ? 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)' : isOff ? 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)' : 'bg-(--portal-standard-surface) text-(--portal-standard-text)'}`}>{formatEnumLabel(state)}</span></div><div role="cell" className="flex-shrink-0"><button type="button" title="Delete flow" aria-label={`Delete ${getFlowDisplayName(flow)}`} onClick={event => { event.stopPropagation(); onDeleteFlow(flow) }} className="flex-shrink-0 p-1.5 rounded text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-danger-text) transition-colors"><TrashIcon className="h-4 w-4" aria-hidden="true" /></button></div></div>
}
