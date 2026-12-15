import { fetchWithAuth, isAuthenticationError } from '@/lib/fetchWithAuth'
import { fetcher } from '@/lib/apiClient'
import { classifyAuthFailure, describeFailureMessage, recoverPortalSession } from '@/lib/clientAuthRecovery'
import { useEffect } from 'react'
import type { AppsModalState, BotsModalState, FlowCounts, FlowsModalState } from '../hooks/useModalStates'

/**
 * Resource Count Badges Component
 * Displays clickable badges for flows, canvas apps, model-driven apps, and agents
 * Separated from EnvironmentCardHeader to reduce complexity
 */

interface EnvironmentProperties {
  linkedEnvironmentMetadata?: {
    instanceUrl?: string
    instanceApiUrl?: string
  }
}

interface EnvResourceCounts {
  [envId: string]: {
    canvasApps?: number
    modelDrivenApps?: number
    /** Every Power Apps type (canvas, model-driven, code, managed, App Builder, other). */
    totalApps?: number
    agents?: number
    flows?: number
  }
}

interface ResourceCountBadgesProps {
  envId: string
  hasDataverse: boolean
  flowCounts: FlowCounts
  envResourceCounts: EnvResourceCounts
  props: EnvironmentProperties
  setFlowCounts: React.Dispatch<React.SetStateAction<FlowCounts>>
  setFlowsModal: (state: FlowsModalState) => void
  setAppsModal: (state: AppsModalState) => void
  setBotsModal: (state: BotsModalState) => void
  fetchJson: <T = unknown>(url: string) => Promise<T>
}

export default function ResourceCountBadges({
  envId,
  hasDataverse,
  flowCounts,
  envResourceCounts,
  props,
  setFlowCounts,
  setFlowsModal,
  setAppsModal,
  setBotsModal,
  fetchJson
}: ResourceCountBadgesProps) {
  // Must be before early return — React hooks rules
  useEffect(() => {
    if (!hasDataverse) return
    const currentCount = flowCounts[envId]
    // Skip if we already have a confirmed non-zero count
    if (currentCount !== undefined && currentCount > 0) return

    fetcher<{ count?: number }>(`/api/power-platform/flows?environmentId=${encodeURIComponent(envId)}&count=true`)
      .then(data => {
        const count = data?.count
        if (count !== undefined) {
          setFlowCounts((prev: FlowCounts) => ({ ...prev, [envId]: count }))
        }
      })
      .catch((err) => {
        if (!isAuthenticationError(err)) {
          console.error('[ResourceCountBadges] Failed to load flow count:', envId, err)
        }
      })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [envId, hasDataverse]) // intentionally omit flowCounts to avoid refetch loop

  if (!hasDataverse) return null

  const handleFlowsClick = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setFlowsModal({ open: true, items: [], title: 'Flows', loading: true, error: null, requiresAuth: false, environmentId: envId, connectors: [], users: {} })
    try {
      const flowsUrl = `/api/power-platform/flows?environmentId=${encodeURIComponent(envId)}`
      const [flowsResponse, connectorsResponse] = await Promise.all([
        fetchWithAuth(flowsUrl),
        fetchWithAuth(`/api/power-platform/connectors?environmentId=${encodeURIComponent(envId)}`)
      ])
      const flowsJson = await flowsResponse.json()
      const connectorsJson = await connectorsResponse.json()
      
      if (!flowsResponse.ok) {
        if (classifyAuthFailure(flowsResponse.status, flowsJson, 'flows')?.kind === 'session') {
          setFlowsModal({ open: false, items: [], title: 'Flows', loading: false, error: null, requiresAuth: false, environmentId: envId, connectors: [], users: {} })
          recoverPortalSession()
        } else if (flowsJson.isDisabledEnvironment) {
          setFlowsModal({ 
            open: true, items: [], title: 'Flows', loading: false, 
            error: flowsJson.error || 'Environment is disabled',
            errorDetails: flowsJson.details, helpText: flowsJson.helpText,
            isDisabledEnvironment: true, requiresAuth: false, environmentId: envId, connectors: [], users: {} 
          })
        } else {
          setFlowsModal({ open: true, items: [], title: 'Flows', loading: false, error: describeFailureMessage(flowsResponse.status, flowsJson, 'flows'), requiresAuth: false, environmentId: envId, connectors: [], users: {} })
        }
        return
      }
      const items = Array.isArray(flowsJson?.value) ? flowsJson.value : []
      const sorted = [...items].sort((a, b) => {
        const aName = a?.properties?.displayName || a?.name || ''
        const bName = b?.properties?.displayName || b?.name || ''
        return aName.localeCompare(bName)
      })
      const connectors = connectorsResponse.ok && Array.isArray(connectorsJson?.value) ? connectorsJson.value : []
      setFlowsModal({ open: true, items: sorted, title: 'Flows', loading: false, error: null, requiresAuth: false, environmentId: envId, connectors, users: {} })
    } catch (e) {
      setFlowsModal({ open: true, items: [], title: 'Flows', loading: false, error: e instanceof Error ? e.message : 'Unknown error', requiresAuth: false, environmentId: envId, connectors: [], users: {} })
    }
  }

  const handleFlowsLegacyClick = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setFlowsModal({ open: true, items: [], title: 'Flows (Legacy)', loading: true, error: null, requiresAuth: false, environmentId: envId, connectors: [], users: {} })
    try {
      const flowsUrl = `/api/power-platform/flows-legacy?environmentId=${encodeURIComponent(envId)}`
      const [flowsResponse, connectorsResponse] = await Promise.all([
        fetchWithAuth(flowsUrl),
        fetchWithAuth(`/api/power-platform/connectors?environmentId=${encodeURIComponent(envId)}`)
      ])
      const flowsJson = await flowsResponse.json()
      const connectorsJson = await connectorsResponse.json()
      
      if (!flowsResponse.ok) {
        if (classifyAuthFailure(flowsResponse.status, flowsJson, 'flows')?.kind === 'session') {
          setFlowsModal({ open: false, items: [], title: 'Flows (Legacy)', loading: false, error: null, requiresAuth: false, environmentId: envId, connectors: [], users: {} })
          recoverPortalSession()
        } else if (flowsJson.isDisabledEnvironment) {
          setFlowsModal({ 
            open: true, items: [], title: 'Flows (Legacy)', loading: false, 
            error: flowsJson.error || 'Environment is disabled',
            errorDetails: flowsJson.details, helpText: flowsJson.helpText,
            isDisabledEnvironment: true, requiresAuth: false, environmentId: envId, connectors: [], users: {} 
          })
        } else {
          setFlowsModal({ open: true, items: [], title: 'Flows (Legacy)', loading: false, error: describeFailureMessage(flowsResponse.status, flowsJson, 'flows'), requiresAuth: false, environmentId: envId, connectors: [], users: {} })
        }
        return
      }
      const items = Array.isArray(flowsJson?.value) ? flowsJson.value : []
      const sorted = [...items].sort((a, b) => {
        const aName = a?.properties?.displayName || a?.name || ''
        const bName = b?.properties?.displayName || b?.name || ''
        return aName.localeCompare(bName)
      })
      const connectors = connectorsResponse.ok && Array.isArray(connectorsJson?.value) ? connectorsJson.value : []
      setFlowsModal({ open: true, items: sorted, title: 'Flows (Legacy)', loading: false, error: null, requiresAuth: false, environmentId: envId, connectors, users: {} })
    } catch (e) {
      setFlowsModal({ open: true, items: [], title: 'Flows (Legacy)', loading: false, error: e instanceof Error ? e.message : 'Unknown error', requiresAuth: false, environmentId: envId, connectors: [], users: {} })
    }
  }

  const handleAppsClick = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setAppsModal({ open: true, items: [], title: 'Power Apps', loading: true, error: null, requiresAuth: false, environmentId: envId, users: {} })
    try {
      const appsResponse = await fetchWithAuth(`/api/power-platform/apps?environmentId=${encodeURIComponent(envId)}`)
      const appsJson = await appsResponse.json()
      if (!appsResponse.ok) {
        if (classifyAuthFailure(appsResponse.status, appsJson, 'apps')?.kind === 'session') {
          setAppsModal({ open: false, items: [], title: 'Power Apps', loading: false, error: null, requiresAuth: false, environmentId: envId, users: {} })
          recoverPortalSession()
        } else {
          setAppsModal({ open: true, items: [], title: 'Power Apps', loading: false, error: describeFailureMessage(appsResponse.status, appsJson, 'apps'), requiresAuth: false, environmentId: envId, users: {} })
        }
        return
      }
      const items = Array.isArray(appsJson?.value) ? appsJson.value : []
      const sorted = [...items].sort((a, b) => {
        const aName = a?.properties?.displayName || a?.name || ''
        const bName = b?.properties?.displayName || b?.name || ''
        return aName.localeCompare(bName)
      })
      const ownerIds = [...new Set(sorted.map(a => a.properties?.owner?.id || a.owner).filter(Boolean))]
      const users: Record<string, string> = {}
      if (ownerIds.length > 0) {
        try {
          const userPromises = ownerIds.map(async (userId: string) => {
            try {
              const userResponse = await fetchWithAuth(`/api/graph/users/${encodeURIComponent(userId)}`)
              if (userResponse.ok) {
                const userData = await userResponse.json()
                return { id: userId, displayName: userData.displayName || userData.userPrincipalName || userId }
              }
            } catch (err) {
              console.error('Failed to fetch user:', userId, err)
            }
            return { id: userId, displayName: userId }
          })
          const userResults = await Promise.all(userPromises)
          userResults.forEach(u => { users[u.id] = u.displayName })
        } catch (err) {
          console.error('Failed to fetch user info:', err)
        }
      }
      setAppsModal({ open: true, items: sorted, title: 'Power Apps', loading: false, error: null, requiresAuth: false, environmentId: envId, users })
    } catch (e) {
      setAppsModal({ open: true, items: [], title: 'Power Apps', loading: false, error: e instanceof Error ? e.message : 'Unknown error', requiresAuth: false, environmentId: envId, users: {} })
    }
  }

  const handleBotsClick = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      const apiInstanceUrl = props.linkedEnvironmentMetadata?.instanceApiUrl || props.linkedEnvironmentMetadata?.instanceUrl
      if (!apiInstanceUrl) {
        setBotsModal({ open: true, items: [], title: 'Copilot Studio Agents', error: 'Instance URL not available', instanceUrl: null, environmentId: envId })
        return
      }
      const json = await fetchJson<{ value?: unknown[] }>(`/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(apiInstanceUrl)}&entitySet=bots&$top=100`)
      const items = Array.isArray(json?.value) ? json.value : []
      const sorted = [...items].sort((a: any, b: any) => (a?.name || '').localeCompare(b?.name || ''))
      setBotsModal({ open: true, items: sorted, title: 'Copilot Studio Agents', error: null, instanceUrl: apiInstanceUrl, environmentId: envId })
    } catch (e) {
      if (!isAuthenticationError(e)) {
        setBotsModal({ open: true, items: [], title: 'Copilot Studio Agents', error: e instanceof Error ? e.message : 'Unknown error', instanceUrl: null, environmentId: envId })
      }
    }
  }

  const flowCount = flowCounts[envId]
  const counts = envResourceCounts[envId]

  return (
    <div className="flex flex-col gap-1 items-start">
      {/* Flow count badge */}
      {flowCount !== undefined && (
        <>
          <button
            type="button"
            onClick={handleFlowsClick}
            className="self-start mr-auto px-2 py-0.5 text-xs font-medium bg-portal-accent-cyan-solid text-white rounded whitespace-nowrap cursor-pointer hover:opacity-80 transition-opacity" 
            title="Total Flows - Click to view"
          >
            ⚡ {flowCount} {flowCount === 1 ? 'Flow' : 'Flows'}
          </button>
          <button
            type="button"
            onClick={handleFlowsLegacyClick}
            className="self-start mr-auto px-2 py-0.5 text-xs font-medium bg-portal-accent-cyan-solid-hover text-white rounded whitespace-nowrap cursor-pointer hover:opacity-80 transition-opacity" 
            title="Flows (Legacy API with lastModifiedTime) - Click to view"
          >
            ⚡ Flows (Legacy)
          </button>
        </>
      )}

      {/* Apps badge (every Power Apps type) */}
      {(counts?.canvasApps !== undefined || counts?.modelDrivenApps !== undefined || counts?.totalApps !== undefined) && (counts.totalApps ?? ((counts.canvasApps || 0) + (counts.modelDrivenApps || 0))) > 0 && (
        <button
          type="button"
          onClick={handleAppsClick}
          className="self-start mr-auto px-2 py-0.5 text-xs font-medium bg-(--portal-standard-action) text-white rounded whitespace-nowrap cursor-pointer hover:opacity-80 transition-opacity" 
          title="Apps (canvas, model-driven, code, managed, and App Builder) - Click to view"
        >
          📱 {counts.totalApps ?? ((counts.canvasApps || 0) + (counts.modelDrivenApps || 0))} {(counts.totalApps ?? ((counts.canvasApps || 0) + (counts.modelDrivenApps || 0))) === 1 ? 'App' : 'Apps'}
        </button>
      )}

      {/* Agents badge */}
      {counts?.agents !== undefined && counts.agents > 0 && (
        <button
          type="button"
          onClick={handleBotsClick}
          className="self-start mr-auto px-2 py-0.5 text-xs font-medium bg-pink-600 text-white rounded whitespace-nowrap cursor-pointer hover:opacity-80 transition-opacity" 
          title="Agents - Click to view"
        >
          🤖 {counts.agents} {counts.agents === 1 ? 'Agent' : 'Agents'}
        </button>
      )}
    </div>
  )
}
