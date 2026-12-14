import { EnvironmentCardNew } from './EnvironmentCardNew'
import { EnvironmentDashboardCard } from './EnvironmentDashboardCard'
import * as modalLoaders from '../services/modalLoaders'
import { classifyAuthFailure, describeFailureMessage, recoverPortalSession } from '@/lib/clientAuthRecovery'
import type React from 'react'
import type {
  ApiCollectionResponse,
  EnvResourceCountsState,
  EnvTransientState,
  EnvironmentRecord,
  ExpandedState,
  OperationFeedback,
  ResourceCounts,
  StateSetter,
  StorageHistory,
  ViewMode,
} from '../types'
import { getErrorMessage, getStringProperty } from '../types'
import type {
  AppsModalState,
  AuditModalState,
  BotsModalState,
  ConnectionsModalState,
  ConnectorsModalState,
  ConversationModalState,
  FlowsModalState,
  PowerPagesModalState,
  SolutionsModalState,
  TablesModalState,
} from '../hooks/useModalStates'

interface EnvironmentDetailsCardsProps {
  paginatedEnvironments: EnvironmentRecord[]
  maxStorageMB: number
  viewMode?: ViewMode
  expanded: ExpandedState
  storageHistory: StorageHistory
  envResourceCounts: EnvResourceCountsState
  setFlowsModal: StateSetter<FlowsModalState>
  setAppsModal: StateSetter<AppsModalState>
  setBotsModal: StateSetter<BotsModalState>
  setSolutionsModal: StateSetter<SolutionsModalState>
  setConnectorsModal: StateSetter<ConnectorsModalState>
  setConnectionsModal: StateSetter<ConnectionsModalState>
  setPowerPagesModal: StateSetter<PowerPagesModalState>
  setTeamsModal: StateSetter<import('../hooks/useModalStates').TeamsModalState>
  envTransient: EnvTransientState
  setEnvTransient: StateSetter<EnvTransientState>
  fetchJson: <T = unknown>(url: string) => Promise<T>
  setTablesModal: StateSetter<TablesModalState>
  setConversationModal: StateSetter<ConversationModalState>
  fetchConversationTranscripts: (instanceUrl: string | undefined) => Promise<void>
  setAuditModal: StateSetter<AuditModalState>
  fetchWithRefresh: (url: string) => Promise<Response>
  setCodeAppsCspModal: StateSetter<{ open: boolean; title: string; environmentId: string | null }>
  setThreatDetectionModal: StateSetter<{ open: boolean; title: string; environmentId: string | null }>
  fetchEnvironmentVariables: (instanceUrl: string | null | undefined) => Promise<void>
  fetchConnectionReferences: (instanceUrl: string | null | undefined) => Promise<void>
  setOrgSettingsModal: StateSetter<{ open: boolean; envKey: string | null; environmentId: string | null; title: string; hasDataverse: boolean }>
  ensureEnvDetails: (environment: EnvironmentRecord) => Promise<void>
  getCountsFromInventoryData: (envId: string) => ResourceCounts | null | undefined
  setEnvResourceCounts: StateSetter<EnvResourceCountsState>
  toggleExpanded: (envKey: string) => void
  handleGrantSpnAccess: (environment: EnvironmentRecord) => Promise<void>
  grantSpnOps: Record<string, OperationFeedback | undefined>
  handleApplyAdminRole: (environment: EnvironmentRecord) => Promise<void>
  applyAdminRoleOps: Record<string, OperationFeedback | undefined>
  onDeleteClick?: (environmentId: string, environmentName: string | null) => void
}

export default function EnvironmentDetailsCards({
  paginatedEnvironments,
  maxStorageMB,
  viewMode = 'card',
  expanded,
  storageHistory,
  envResourceCounts,
  setFlowsModal,
  setBotsModal,
  setSolutionsModal,
  setConnectorsModal,
  setConnectionsModal,
  setPowerPagesModal,
  setTeamsModal,
  envTransient,
  setEnvTransient,
  fetchJson,
  setTablesModal,
  setConversationModal,
  fetchConversationTranscripts,
  setAuditModal,
  fetchWithRefresh,
  setCodeAppsCspModal,
  setThreatDetectionModal,  fetchEnvironmentVariables,
  fetchConnectionReferences,
  setOrgSettingsModal,
  ensureEnvDetails,
  getCountsFromInventoryData,
  setEnvResourceCounts,
  toggleExpanded,
  handleGrantSpnAccess,
  grantSpnOps,
  handleApplyAdminRole,
  applyAdminRoleOps,
  onDeleteClick,
}: EnvironmentDetailsCardsProps): React.ReactElement[] {
  return paginatedEnvironments.map((environment, index) => {
    const props = environment.properties || {}
    const isDefaultEnv = props.isDefault || environment.properties?.isDefault

    const baseEnvId = environment.name || environment.id
    // Strip any resource-path prefix to get the bare GUID for deletion
    const normalizedBaseId = baseEnvId.includes('/environments/')
      ? (baseEnvId.split('/environments/').pop()?.split('/')[0] ?? baseEnvId)
      : baseEnvId
    let envId = baseEnvId
    if (isDefaultEnv && envId && !String(envId).startsWith('Default-')) {
      envId = `Default-${envId}`
    }
    const envKey = environment.id || environment.name || String(index)
    const isExpanded = !!expanded[envKey]

    console.log(`[Environments] Looking up counts for environment:`, {
      displayName: environment.displayName,
      envId,
      baseEnvId,
      envName: environment.name,
      envIdProp: environment.id,
      availableKeys: Object.keys(envResourceCounts),
      totalAvailableKeys: Object.keys(envResourceCounts).length,
    })

    // Try to match counts using multiple possible keys
    // 1. Try the full environment name/id
    // 2. Try extracting GUID from path (if it's a full resource path)
    let counts = envResourceCounts[envId] || envResourceCounts[baseEnvId]
    if (!counts && envId.includes('/environments/')) {
      const guidMatch = envId.match(/\/environments\/([^/]+)/)
      if (guidMatch) {
        counts = envResourceCounts[guidMatch[1]]
        console.log(`[Environments] Found counts via GUID extraction: ${guidMatch[1]}`, counts)
      }
    }

    if (!counts) {
      console.log(`[Environments] No counts found for ${envId}, using defaults`)
    } else {
      console.log(`[Environments] Found counts for ${envId}:`, counts)
    }

    counts = counts || {}

    const toggleDetails = async () => {
      if (!isExpanded) {
        await ensureEnvDetails(environment)
        const newCounts = getCountsFromInventoryData(envId)
        if (newCounts) {
          setEnvResourceCounts(prev => ({ ...prev, [envId]: newCounts }))
        }
      }
      toggleExpanded(envKey)
    }
    const detailsId = `environment-details-${envKey}`

    return (
      <div key={environment.id || index} className={viewMode === 'list' ? 'w-full' : (isExpanded ? 'col-span-full' : 'h-full')}>
        <EnvironmentDashboardCard
          environment={environment}
          maxStorageMB={maxStorageMB}
          isExpanded={isExpanded}
          detailsId={detailsId}
          onToggle={toggleDetails}
        />
        <div id={detailsId} hidden={!isExpanded} className="mt-3">
        <EnvironmentCardNew
          environment={environment}
          viewMode={viewMode}
          storageHistory={storageHistory?.[baseEnvId] || storageHistory?.[envId] || []}
          flowCount={counts.flows}
          desktopFlowCount={counts.desktopFlows}
          appsCount={counts.totalApps ?? ((counts.canvasApps || 0) + (counts.modelDrivenApps || 0))}
          canvasAppsCount={counts.canvasApps}
          modelDrivenAppsCount={counts.modelDrivenApps}
          codeAppsCount={counts.codeApps}
          managedAppsCount={counts.managedApps}
          appBuilderAppsCount={counts.appBuilderApps}
          appCountsUnavailable={counts.appCountsUnavailable}
          agentsCount={counts.agents}
          powerPagesCount={counts.powerPages}
          isExpanded={isExpanded}
          onFlowsClick={() => {
            window.location.href = `/power-platform/flows?environmentId=${encodeURIComponent(envId)}`
          }}
          onDesktopFlowsClick={() => {
            window.location.href = `/power-platform/flows?environmentId=${encodeURIComponent(envId)}&view=desktop`
          }}
          onFlowsLegacyClick={async () => {
            await modalLoaders.loadFlowsLegacyModal(envId, setFlowsModal)
          }}
          onAppsClick={() => {
            window.location.href = `/power-platform/apps?environmentId=${encodeURIComponent(envId)}&filter=canvas`
          }}
          onModelDrivenAppsClick={() => {
            window.location.href = `/power-platform/apps?environmentId=${encodeURIComponent(envId)}&filter=model-driven`
          }}
          onAppKindClick={(kind) => {
            window.location.href = `/power-platform/apps?environmentId=${encodeURIComponent(envId)}&filter=${kind}`
          }}
          onAgentsClick={async () => {
            try {
              const apiInstanceUrl =
                props.linkedEnvironmentMetadata?.instanceApiUrl || props.linkedEnvironmentMetadata?.instanceUrl
              const response = await fetchWithRefresh(
                `/api/power-platform/dataverse/bots?instanceUrl=${encodeURIComponent(String(apiInstanceUrl))}`
              )
              const botsJson = await response.json() as ApiCollectionResponse<unknown>
              if (classifyAuthFailure(response.status, botsJson, 'agents')?.kind === 'session') {
                recoverPortalSession()
                return
              }
              if (!response.ok) {
                const errMsg = botsJson.code === '0x80072560'
                  ? 'The application is not a member of this Dataverse organization. Grant the app access in the environment admin settings.'
                  : botsJson.code === '0x8004a104'
                  ? 'This Dataverse organization is currently disabled or being restored. Try again once the environment is back online.'
                  : describeFailureMessage(response.status, botsJson, 'agents')
                setBotsModal({ open: true, items: [], title: 'Copilot Studio Agents', error: errMsg, environmentId: envId })
                return
              }
              const bots = Array.isArray(botsJson?.value) ? botsJson.value : []
              const sorted = bots.sort((a, b) => (getStringProperty(a, 'name') || '').localeCompare(getStringProperty(b, 'name') || ''))
              setBotsModal({ open: true, items: sorted, title: 'Copilot Studio Agents', error: null, environmentId: envId })
            } catch (e) {
              setBotsModal({ open: true, items: [], title: 'Copilot Studio Agents', error: getErrorMessage(e), environmentId: envId })
            }
          }}
          onSolutionsClick={async () => {
            await modalLoaders.loadSolutionsModal(props.linkedEnvironmentMetadata?.instanceUrl as string, setSolutionsModal, baseEnvId)
          }}
          onConnectorsClick={async () => {
            await modalLoaders.loadConnectorsModal(envId, setConnectorsModal)
          }}
          onConnectionsClick={async () => {
            await modalLoaders.loadConnectionsModal(envId, setConnectionsModal)
          }}
          onPowerPagesClick={async () => {
            await modalLoaders.loadPowerPagesModal(envId, setPowerPagesModal)
          }}
          onTeamsClick={async () => {
            await modalLoaders.loadTeamsModal(
              envKey,
              props.linkedEnvironmentMetadata?.instanceUrl as string,
              setTeamsModal,
              setEnvTransient,
              fetchJson
            )
          }}
          onTablesClick={async () => {
            const environmentIdForLogs = (() => {
              const raw = String(environment?.name || environment?.id || '')
              const match = raw.match(/\/environments\/([^/]+)/)
              if (match?.[1]) return match[1]
              const parts = raw.split('/').filter(Boolean)
              const last = parts[parts.length - 1]
              if (!last) return null
              return last.startsWith('Default-') ? last.slice('Default-'.length) : last
            })()
            await modalLoaders.loadTablesModal(
              envKey,
              props.linkedEnvironmentMetadata?.instanceUrl as string,
              environmentIdForLogs,
              setTablesModal,
              setEnvTransient,
              fetchJson
            )
          }}
          onTranscriptsClick={() => {
            setConversationModal({
              open: true,
              items: [],
              title: 'Conversation Transcripts',
              loading: true,
              error: null,
              instanceUrl: props.linkedEnvironmentMetadata?.instanceUrl as string,
            })
            void fetchConversationTranscripts(props.linkedEnvironmentMetadata?.instanceUrl)
          }}
          onAuditClick={async () => {
            setAuditModal({
              open: true,
              items: [],
              title: 'Dataverse Auditing',
              loading: true,
              error: null,
              instanceUrl: props.linkedEnvironmentMetadata?.instanceUrl as string,
              nextToken: null,
            })
            try {
              const params = new URLSearchParams({
                instanceUrl: props.linkedEnvironmentMetadata?.instanceUrl as string,
                entitySet: 'audits',
                // Fields per Dataverse Web API audit EntityType schema:
                // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/auditing/retrieve-audit-data?tabs=webapi
                // Note: attributemask is excluded (docs say "Don't use this data")
                // Only userid OR callinguserid can be expanded (not both simultaneously)
                '$select': 'auditid,createdon,action,operation,objecttypecode,_objectid_value,_userid_value,_callinguserid_value,transactionid,useradditionalinfo',
                '$expand': 'userid($select=fullname,domainname)',
                '$orderby': 'createdon desc',
                '$top': '100',
                includeAnnotations: 'true',
              })
              const response = await fetchWithRefresh(`/api/power-platform/dataverse/query?${params.toString()}`)
              const json = await response.json()
              if (!response.ok) {
                if (classifyAuthFailure(response.status, json, 'Dataverse auditing')?.kind === 'session') {
                  recoverPortalSession()
                  return
                }
                setAuditModal({
                  open: true,
                  items: [],
                  title: 'Dataverse Auditing',
                  loading: false,
                  error: describeFailureMessage(response.status, json, 'Dataverse auditing'),
                  instanceUrl: props.linkedEnvironmentMetadata?.instanceUrl ?? null,
                  nextToken: null,
                })
                return
              }
              const items = Array.isArray(json?.value) ? json.value : []
              setAuditModal({
                open: true,
                items,
                title: `Dataverse Auditing (${items.length} records)`,
                loading: false,
                error: null,
                instanceUrl: props.linkedEnvironmentMetadata?.instanceUrl ?? null,
                nextToken: json?.next ?? null,
              })
            } catch (e) {
              setAuditModal({
                open: true,
                items: [],
                title: 'Dataverse Auditing',
                loading: false,
                error: getErrorMessage(e),
                instanceUrl: props.linkedEnvironmentMetadata?.instanceUrl ?? null,
                nextToken: null,
              })
            }
          }}
          onDataverseAnalyticsClick={() => {
            const instanceUrl = props.linkedEnvironmentMetadata?.instanceUrl || props.linkedEnvironmentMetadata?.instanceApiUrl
            const target = instanceUrl
              ? `/power-platform/dataverse-analytics?environment=${encodeURIComponent(instanceUrl)}`
              : '/power-platform/dataverse-analytics'
            window.location.href = target
          }}
          onPowerAppLaunchesClick={() => {
            window.location.href = `/power-platform/audit/power-app-launches?environmentId=${encodeURIComponent(envId)}`
          }}
          onCodeAppsCspClick={() => {
            const displayName = props.displayName || environment.displayName || environment.name || 'Environment'
            setCodeAppsCspModal({
              open: true,
              title: `Code Apps CSP — ${displayName}`,
              environmentId: envId,
            })
          }}
          onThreatDetectionClick={() => {
            const displayName = props.displayName || environment.displayName || environment.name || 'Environment'
            setThreatDetectionModal({
              open: true,
              title: `Real-time threat protection — ${displayName}`,
              environmentId: envId,
            })
          }}
          onEnvironmentVariablesClick={() => fetchEnvironmentVariables(props.linkedEnvironmentMetadata?.instanceUrl)}
          onConnectionReferencesClick={() => fetchConnectionReferences(props.linkedEnvironmentMetadata?.instanceUrl)}
          onOrgSettingsClick={() => {
            const hasDataverse = props.databaseType?.toLowerCase() === 'commondataservice'
            const displayName = props.displayName || environment.displayName || environment.name || 'Environment'
            setOrgSettingsModal({
              open: true,
              envKey,
              environmentId: isDefaultEnv && !/^Default-/i.test(normalizedBaseId) ? `Default-${normalizedBaseId}` : normalizedBaseId,
              title: `Environment Settings — ${displayName}`,
              hasDataverse: !!hasDataverse,
            })
          }}
          onExpand={toggleDetails}
          onGrantSpnAccess={() => handleGrantSpnAccess(environment)}
          grantSpnOp={grantSpnOps[envId]}
          onApplyAdminRole={() => handleApplyAdminRole(environment)}
          applyAdminRoleOp={applyAdminRoleOps[envId]}
          orgData={envTransient[envKey]?.orgData ?? null}
          onDelete={onDeleteClick && !isDefaultEnv
            ? () => onDeleteClick(normalizedBaseId, props.displayName || environment.name || null)
            : undefined
          }
        />
        </div>
      </div>
    )
  })
}
