'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import dynamicImport from 'next/dynamic'
import { useSearchParams } from 'next/navigation'
import { signIn, useSession } from 'next-auth/react'
import { BoltIcon } from '@heroicons/react/24/outline'
import { useApiData } from '@/lib/apiClient'
import { classifyAuthFailure, recoverPortalSession } from '@/lib/clientAuthRecovery'
import PageHeader from '@/app/components/PageHeader'
import EnvironmentSelector from './EnvironmentSelector'
import FlowAuthState from './FlowAuthState'
import FlowList from './FlowList'
import FlowModals from './FlowModals'
import type { DesktopFlowListItem } from './DesktopFlowDetailsModal'
import type { ConnectorResponse, DesktopFlowsResponse, Environment, EnvironmentsResponse, Flow, FlowsResponse, FlowView } from '../types'
import { connectorCatalogToMap } from '../../environments/utils/connectorBadges'

const FlowDiagram = dynamicImport(() => import('@/app/components/FlowDiagram'), { ssr: false, loading: () => null })

export default function PowerAutomateFlowsContent() {
  const searchParams = useSearchParams()
  const environmentIdFromUrl = searchParams.get('environmentId')
  const viewFromUrl = searchParams.get('view') as FlowView | null
  const { status } = useSession()
  const [selectedEnvironment, setSelectedEnvironment] = useState('')
  const [selectedFlow, setSelectedFlow] = useState<Flow | null>(null)
  const [showFlowLogs, setShowFlowLogs] = useState(false)
  const [selectedFlowForLogs, setSelectedFlowForLogs] = useState<Flow | null>(null)
  const [shareFlowTarget, setShareFlowTarget] = useState<Flow | null>(null)
  const [deleteFlowTarget, setDeleteFlowTarget] = useState<Flow | null>(null)
  const [flowView, setFlowView] = useState<FlowView>(viewFromUrl === 'desktop' ? 'desktop' : 'cloud')
  const [selectedDesktopFlow, setSelectedDesktopFlow] = useState<DesktopFlowListItem | null>(null)
  const [showDesktopFlowDetail, setShowDesktopFlowDetail] = useState(false)
  const [showCreateCloudFlow, setShowCreateCloudFlow] = useState(false)
  const [showFlowAiChat, setShowFlowAiChat] = useState(false)
  const [flowAiChatContext, setFlowAiChatContext] = useState<Record<string, unknown> | null>(null)
  const [flowSearch, setFlowSearch] = useState('')
  const shouldFetchEnvironments = status === 'authenticated'
  const { data: environmentsData, error: environmentsError, isLoading: environmentsLoading, isValidating: environmentsValidating, mutate: mutateEnvironments } = useApiData<EnvironmentsResponse>(shouldFetchEnvironments ? '/api/power-platform/environments' : null, { revalidateOnFocus: false, dedupingInterval: 10000 })
  const shouldFetchFlows = selectedEnvironment && status === 'authenticated'
  const environmentQuery = `environmentId=${encodeURIComponent(selectedEnvironment)}`
  const flowsEndpoint = flowView === 'desktop' ? `/api/power-platform/desktop-flows?${environmentQuery}` : `/api/power-platform/flows-legacy?${environmentQuery}`
  const { data: flowsData, error: flowsError, isLoading: flowsLoading, isValidating: flowsValidating, mutate: mutateFlows } = useApiData<FlowsResponse | DesktopFlowsResponse>(shouldFetchFlows ? flowsEndpoint : null, { revalidateOnFocus: false, dedupingInterval: 5000 })
  const { data: connectorsData } = useApiData<ConnectorResponse>(shouldFetchFlows ? `/api/power-platform/connectors?${environmentQuery}` : null, { revalidateOnFocus: false, dedupingInterval: 300000 })

  const environments = useMemo(() => environmentsData?.value ?? [], [environmentsData])
  const flows = useMemo(() => flowsData?.value ?? [], [flowsData])
  const connectors = useMemo(() => connectorsData?.value ?? [], [connectorsData])
  const connectorCatalog = useMemo(() => connectorCatalogToMap(connectors), [connectors])
  const loadedAt = useMemo(() => (flowsData ? new Date() : null), [flowsData])
  const selectedEnvironmentName = getEnvironmentDisplayName(environments, selectedEnvironment)
  const searchLower = flowSearch.toLowerCase()
  const filteredFlows = useMemo(() => searchLower ? (flows as Flow[]).filter(flow => String(flow.properties?.displayName || flow.name || '').toLowerCase().includes(searchLower) || (flow.description && String(flow.description).toLowerCase().includes(searchLower))) : (flows as Flow[]), [flows, searchLower])
  const filteredDesktopFlows = useMemo(() => searchLower ? (flows as DesktopFlowListItem[]).filter(flow => (flow.name || '').toLowerCase().includes(searchLower)) : (flows as DesktopFlowListItem[]), [flows, searchLower])

  const environmentsAuth = environmentsError ? classifyAuthFailure(environmentsError.status, environmentsError, 'environments') : null
  const flowsAuth = flowsError ? classifyAuthFailure(flowsError.status, flowsError, 'flows') : null
  const flowsSessionExpired = flowsAuth?.kind === 'session'
  const environmentsErrorMessage = environmentsError ? (environmentsAuth?.kind === 'session' ? 'Your sign-in has expired. Signing you in again...' : environmentsAuth?.message || environmentsError.message || 'Failed to load environments') : (status === 'unauthenticated' ? 'You must be signed in to view flows.' : null)
  const flowsErrorMessage = flowsError ? (flowsSessionExpired ? 'Your sign-in has expired. Signing you in again...' : flowsAuth?.message || flowsError.details || flowsError.message || 'Failed to load flows') : null

  // The shared fetcher normally starts this already; the call is a no-op when it has.
  useEffect(() => { if (flowsSessionExpired) recoverPortalSession() }, [flowsSessionExpired])
  useEffect(() => {
    if (environmentIdFromUrl && environments.length > 0 && !selectedEnvironment) {
      const exists = environments.some(env => env.name.split('/').pop() === environmentIdFromUrl)
      if (exists) {
        const timer = window.setTimeout(() => setSelectedEnvironment(environmentIdFromUrl), 0)
        return () => window.clearTimeout(timer)
      }
    }
  }, [environmentIdFromUrl, environments, selectedEnvironment])
  useEffect(() => { if (status === 'unauthenticated') void signIn('azure-ad') }, [status])
  if (status === 'loading') return <FlowAuthState message="Checking authentication..." />
  if (status === 'unauthenticated') return <FlowAuthState message="Redirecting to sign in..." />

  const refresh = async () => { await Promise.all([mutateEnvironments(), selectedEnvironment ? mutateFlows() : Promise.resolve()]) }
  const refreshing = environmentsLoading || environmentsValidating || flowsLoading || flowsValidating

  return (
    <div className="container mx-auto py-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Power Automate Flows"
        description="Browse cloud and desktop flows for the selected Power Platform environment."
        icon={BoltIcon}
        accent="purple"
        scope={selectedEnvironmentName ? <span>{selectedEnvironmentName}</span> : <span>No environment selected</span>}
        updatedAt={loadedAt}
        onRefresh={refresh}
        refreshing={refreshing}
      />
      {selectedEnvironment && <Link className="portal-btn portal-btn-secondary mb-4" prefetch={false} href={{ pathname: '/power-platform/inventory-reports', query: { report: 'flow-dataverse-correlation', environmentId: selectedEnvironment } }}>Open this environment&apos;s flow inventory report</Link>}
      {selectedEnvironment && <Link className="portal-btn portal-btn-secondary mb-4 ml-2" prefetch={false} href={{ pathname: '/power-platform/flows/migration-readiness', query: { sourceEnvironmentId: selectedEnvironment } }}>Check migration readiness</Link>}
      <EnvironmentSelector environments={environments} selectedEnvironment={selectedEnvironment} loading={environmentsLoading} errorMessage={environmentsErrorMessage} onChange={environmentId => { setSelectedEnvironment(environmentId); setFlowSearch('') }} />
      <div className="mb-4 flex flex-wrap items-start gap-3">
        {selectedEnvironment && !flowsLoading && flows.length > 0 && <FlowSearch flowSearch={flowSearch} setFlowSearch={setFlowSearch} matchCount={(flowView === 'desktop' ? filteredDesktopFlows : filteredFlows).length} totalCount={flows.length} />}
        <FlowToolbar selectedEnvironment={selectedEnvironment} flowView={flowView} setFlowView={view => { setFlowView(view); setFlowSearch('') }} setShowCreateCloudFlow={setShowCreateCloudFlow} />
      </div>
      {selectedEnvironment && flowView === 'desktop' && <DesktopFlowNotice />}
      <FlowList selectedEnvironment={selectedEnvironment} flowView={flowView} flows={flows as Array<Flow | DesktopFlowListItem>} filteredFlows={filteredFlows} filteredDesktopFlows={filteredDesktopFlows} flowSearch={flowSearch} flowsLoading={flowsLoading} flowsErrorMessage={flowsErrorMessage} connectorCatalog={connectorCatalog} onViewFlow={setSelectedFlow} onViewDesktopFlow={flow => { setSelectedDesktopFlow(flow); setShowDesktopFlowDetail(true) }} onDeleteFlow={setDeleteFlowTarget} onClearSearch={() => setFlowSearch('')} onCreateFlow={() => setShowCreateCloudFlow(true)} />
      {selectedFlow && <FlowDiagram flow={selectedFlow} onClose={() => { setSelectedFlow(null); setShowFlowAiChat(false); setFlowAiChatContext(null) }} environmentId={selectedEnvironment} connectors={connectors} onViewFlowRuns={flow => { setSelectedFlowForLogs(flow as Flow); setShowFlowLogs(true) }} onShare={flow => setShareFlowTarget(flow as Flow)} onDelete={flow => setDeleteFlowTarget(flow as Flow)} onStartAiChat={context => { setFlowAiChatContext(context); setShowFlowAiChat(true) }} />}
      <FlowModals environmentId={selectedEnvironment} deleteFlowTarget={deleteFlowTarget} setDeleteFlowTarget={setDeleteFlowTarget} selectedFlow={selectedFlow} setSelectedFlow={setSelectedFlow} shareFlowTarget={shareFlowTarget} setShareFlowTarget={setShareFlowTarget} flowAiChatContext={flowAiChatContext} showFlowAiChat={showFlowAiChat} setShowFlowAiChat={setShowFlowAiChat} setFlowAiChatContext={setFlowAiChatContext} showCreateCloudFlow={showCreateCloudFlow} setShowCreateCloudFlow={setShowCreateCloudFlow} flowView={flowView} mutateFlows={() => { void mutateFlows() }} showFlowLogs={showFlowLogs} selectedFlowForLogs={selectedFlowForLogs} setShowFlowLogs={setShowFlowLogs} setSelectedFlowForLogs={setSelectedFlowForLogs} showDesktopFlowDetail={showDesktopFlowDetail} selectedDesktopFlow={selectedDesktopFlow} setShowDesktopFlowDetail={setShowDesktopFlowDetail} setSelectedDesktopFlow={setSelectedDesktopFlow} />
    </div>
  )
}

function getEnvironmentDisplayName(environments: Environment[], selectedEnvironment: string): string {
  if (!selectedEnvironment) return ''
  const environment = environments.find(env => env.name.split('/').pop() === selectedEnvironment || env.name === selectedEnvironment)
  return environment?.properties?.displayName || selectedEnvironment
}

function FlowToolbar({ selectedEnvironment, flowView, setFlowView, setShowCreateCloudFlow }: { selectedEnvironment: string; flowView: FlowView; setFlowView: (view: FlowView) => void; setShowCreateCloudFlow: (value: boolean) => void }) {
  if (!selectedEnvironment) return null
  return (
    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
      {flowView === 'cloud' && <button type="button" onClick={() => setShowCreateCloudFlow(true)} className="portal-btn portal-btn-primary portal-btn-sm">Create cloud flow</button>}
      <div role="group" aria-label="Flow type" className="inline-flex rounded-md overflow-hidden portal-pill border p-0.5 gap-0.5">
        <button type="button" onClick={() => setFlowView('cloud')} aria-pressed={flowView === 'cloud'} className={`portal-btn portal-btn-sm ${flowView === 'cloud' ? 'portal-btn-primary' : 'portal-btn-secondary'}`}>Cloud</button>
        <button type="button" onClick={() => setFlowView('desktop')} aria-pressed={flowView === 'desktop'} className={`portal-btn portal-btn-sm ${flowView === 'desktop' ? 'portal-btn-primary' : 'portal-btn-secondary'}`}>Desktop</button>
      </div>
    </div>
  )
}

function DesktopFlowNotice() {
  return <div className="mb-4 p-3 bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/30 rounded-lg"><div className="text-sm text-(--portal-standard-info-text)"><strong>Desktop Flows (Dataverse)</strong><p className="mt-1 text-(--portal-standard-info-text)">Desktop flows are listed via the Dataverse Web API (workflows with category = 6).</p></div></div>
}

function FlowSearch({ flowSearch, setFlowSearch, matchCount, totalCount }: { flowSearch: string; setFlowSearch: (value: string) => void; matchCount: number; totalCount: number }) {
  return (
    <div className="min-w-64 flex-1 max-w-xl">
      <div className="relative">
        <svg xmlns="http://www.w3.org/2000/svg" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-(--portal-standard-muted) pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" /></svg>
        <input type="search" placeholder="Search flows…" value={flowSearch} onChange={event => setFlowSearch(event.target.value)} className="w-full pl-9 pr-4 py-2 border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-panel) text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-(--portal-standard-info-text) text-sm" aria-label="Search flows" />
        {flowSearch && <button type="button" onClick={() => setFlowSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-(--portal-standard-muted) hover:text-(--portal-standard-text)" aria-label="Clear search"><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg></button>}
      </div>
      {flowSearch && <p role="status" className="text-xs text-(--portal-standard-muted) mt-1">{matchCount} of {totalCount} flow{totalCount !== 1 ? 's' : ''} match</p>}
    </div>
  )
}
