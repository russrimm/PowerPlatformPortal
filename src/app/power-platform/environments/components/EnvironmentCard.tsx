'use client'

import { ChevronDownIcon } from '@heroicons/react/24/outline'
import React from 'react'
import { ENV_STYLES } from '../envStyles'
import * as modalLoaders from '../services/modalLoaders'
import { formatBytes } from '../utils/formatters'
import { EnvironmentGovernanceSection } from './EnvironmentGovernanceSection'
import { EnvironmentOverviewSection } from './EnvironmentOverviewSection'
import { EnvironmentSettingsSection } from './EnvironmentSettingsSection'
import { EnvironmentStatusBadges } from './EnvironmentStatusBadges'
import { EnvironmentStorageBars } from './EnvironmentStorageBars'
import { EnvironmentTypeBadge } from './EnvironmentTypeBadge'

interface EnvironmentCardProps {
  environment: any
  index: number
  envTransient: Record<string, any>
  expanded: Record<string, boolean>
  envSelectedSection: Record<string, string>
  flowCounts: Record<string, number>
  envResourceCounts: Record<string, any>
  globalMaxStorage: number
  managedEnvOps: Record<string, any>
  envStateOps: Record<string, any>
  backupOps: Record<string, any>
  failoverOps: Record<string, any>
  restoreOps: Record<string, any>
  copyOps: Record<string, any>
  resetOps: Record<string, any>
  deleteEnvOps: Record<string, any>
  backupsList: Record<string, any>
  showBackups: Record<string, boolean>
  isDevelopment: boolean
  session: any
  ensureEnvDetails: (env: any) => Promise<void>
  toggleExpanded: (key: string) => void
  setEnvSelectedSection: React.Dispatch<React.SetStateAction<Record<string, string>>>
  setFlowCounts: React.Dispatch<React.SetStateAction<Record<string, number>>>
  setFlowsModal: (state: any) => void
  setAppsModal: (state: any) => void
  setBotsModal: (state: any) => void
  setTenantAppsModal: (state: any) => void
  setSolutionsModal: (state: any) => void
  setConnectorsModal: (state: any) => void
  setPowerPagesModal: (state: any) => void
  setTeamsModal: (state: any) => void
  setTablesModal: (state: any) => void
  setConversationModal: (state: any) => void
  setAuditModal: (state: any) => void
  setEnvTransient: React.Dispatch<React.SetStateAction<Record<string, any>>>
  setShowBackups: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  handleEnableManagedEnvironment: (envKey: string) => Promise<void>
  handleDisableManagedEnvironment: (envKey: string) => Promise<void>
  handleEnableEnvironment: (envKey: string) => Promise<void>
  handleDisableEnvironment: (envKey: string) => Promise<void>
  handleCreateBackup: (envKey: string, envName: string, label?: string) => Promise<void>
  handleGetBackups: (envKey: string, envName: string) => Promise<void>
  handleForceFailover: (envKey: string, envName: string) => Promise<void>
  handleRestoreEnvironment: (envKey: string, envName: string, restorePointDateTime: string) => Promise<void>
  handleCopyEnvironment: (envKey: string, envName: string, targetEnvironmentId: string, copyType: 'MinimalCopy' | 'FullCopy') => Promise<void>
  handleResetEnvironment: (envKey: string, envName: string) => Promise<void>
  handleDeleteEnvironment: (envKey: string, envName: string) => Promise<void>
  formatRetentionPeriod: (period: string) => string
  canDelete: (session: any) => boolean
  fetchJson: (url: string) => Promise<any>
  fetchConversationTranscripts: (instanceUrl: string) => Promise<void>
}

export default function EnvironmentCard({
  environment,
  index,
  envTransient,
  expanded,
  envSelectedSection,
  flowCounts,
  envResourceCounts,
  globalMaxStorage,
  managedEnvOps,
  envStateOps,
  backupOps,
  failoverOps,
  restoreOps,
  copyOps,
  resetOps,
  deleteEnvOps,
  backupsList,
  showBackups,
  isDevelopment,
  session,
  ensureEnvDetails,
  toggleExpanded,
  setEnvSelectedSection,
  setFlowCounts,
  setFlowsModal,
  setAppsModal,
  setBotsModal,
  setTenantAppsModal,
  setSolutionsModal,
  setConnectorsModal,
  setPowerPagesModal,
  setTeamsModal,
  setTablesModal,
  setConversationModal,
  setAuditModal,
  setEnvTransient,
  setShowBackups,
  handleEnableManagedEnvironment,
  handleDisableManagedEnvironment,
  handleEnableEnvironment,
  handleDisableEnvironment,
  handleCreateBackup,
  handleGetBackups,
  handleForceFailover,
  handleRestoreEnvironment,
  handleCopyEnvironment,
  handleResetEnvironment,
  handleDeleteEnvironment,
  formatRetentionPeriod,
  canDelete,
  fetchJson,
  fetchConversationTranscripts
}: EnvironmentCardProps) {
  const envKey = environment.id || environment.name || String(index)
  
  // Merge properties, ensuring capacity from original environment is preserved if detail doesn't have it
  const detailProps = envTransient[envKey]?.detail?.properties || {}
  const baseProps = environment.properties || {}
  const props = {
    ...baseProps,
    ...detailProps,
    // Ensure capacity is preserved from whichever source has it
    // Prefer detailProps.capacity if it has items, otherwise use baseProps.capacity
    capacity: (Array.isArray(detailProps.capacity) && detailProps.capacity.length > 0) 
      ? detailProps.capacity 
      : (baseProps.capacity || [])
  }
  
  const hasCapacity = props.capacity && props.capacity.length > 0
  const isExpanded = !!expanded[envKey]

  // Debug: Log capacity data
  if (hasCapacity && isDevelopment) {
    // Capacity data available for debugging if needed
  }

  // Extract storage data for visualization - include ALL capacity types
  const storageData: Array<{ type: string; actual: number; unit: string; displayName: string }> = []
  if (hasCapacity) {
    props.capacity.forEach((cap: any) => {
      const type = String(cap.capacityType || '').toLowerCase()
      const actual = Number(cap.actualConsumption) || 0
      // Skip finops entries as they're not relevant storage metrics
      if (!type.includes('finops')) {
        storageData.push({
          type: cap.capacityType,
          actual,
          unit: cap.capacityUnit,
          displayName: cap.capacityType.replace(/([A-Z])/g, ' $1').trim() // Convert camelCase to spaces
        })
      }
    })
  }

  // Determine gradient color based on environment type
  const envType = props.environmentSku
  const isDefaultEnv = props.isDefault || environment.properties?.isDefault
  
  // Get styling from constants, with fallback to Production defaults
  const styleKey = isDefaultEnv ? 'Default' : (envType || 'Production')
  const envStyle = ENV_STYLES[styleKey as keyof typeof ENV_STYLES] || ENV_STYLES.Production
  const bgColor = envStyle.bgColor
  const textColorClass = envStyle.textColor

  // Check if environment has Dataverse
  const hasDataverse = props.databaseType && String(props.databaseType).toLowerCase() === 'commondataservice'
  
  // Get environment ID - ensure Default environments keep their "Default-" prefix
  let envId = environment.name || environment.id
  if (isDefaultEnv && envId && !envId.startsWith('Default-')) {
    envId = `Default-${envId}`
  }

  return (
    <div key={environment.id || index} className="portal-card border border-white/10 rounded-2xl overflow-hidden flex flex-col">
      <div 
        className="flex-1 flex flex-col env-card-header" 
        data-bg-color={bgColor}
        {...({ style: { backgroundColor: bgColor } } as any)}
      >
        <button
          type="button"
          onClick={async () => { 
            await ensureEnvDetails(environment)
            toggleExpanded(envKey)
          }}
          {...({ 'aria-expanded': isExpanded ? 'true' : 'false' } as any)}
          aria-controls={`env-details-${envKey}`}
          className={`flex-1 w-full ${isExpanded ? 'px-6 py-4' : 'px-4 py-3'} text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/60 cursor-pointer flex flex-col justify-between`}
        >
          {/* Top section with name, badges, and counts */}
          <div>
            {/* Three-column layout: Name (left), Status badges (center), Resource counts (right) */}
            <div className="flex items-start justify-between gap-4">
              {/* Left column: Environment name and type */}
              <div className="flex-1 min-w-0">
                <h3 className={`text-base font-bold ${textColorClass} truncate`}>{props.displayName || environment.name}</h3>
                {/* Environment type badge */}
                <EnvironmentTypeBadge 
                  environmentSku={props.environmentSku}
                  isDefaultEnv={isDefaultEnv}
                />
              </div>

              {/* Center column: Status badges stacked vertically - aligned with environment type badge */}
              <EnvironmentStatusBadges props={props} />
              
              {/* Right column: Resource count badges */}
              <div className="flex flex-col gap-1 items-end flex-shrink-0">
                {hasDataverse && (() => {
                  const count = flowCounts[envId]
                  if (count !== undefined) {
                    return (
                      <span 
                        onClick={async (e) => {
                          e.stopPropagation()
                          await modalLoaders.loadFlowsModal(envId, setFlowsModal)
                        }}
                        className="inline-block px-2 py-0.5 text-xs font-medium bg-portal-accent-cyan-solid text-white rounded whitespace-nowrap w-fit cursor-pointer hover:opacity-80 transition-opacity" 
                        title="Total Flows - Click to view"
                      >
                        ⚡ {count} {count === 1 ? 'Flow' : 'Flows'}
                      </span>
                    )
                  }
                  // Fetch flow count if not already loaded
                  if (!flowCounts[envId]) {
                    fetch(`/api/power-platform/flows?environmentId=${encodeURIComponent(envId)}&count=true`)
                      .then(res => {
                        if (res.status === 401) {
                          console.log('[Flows] Authentication required for flow counts')
                          return null
                        }
                        return res.json()
                      })
                      .then(data => {
                        if (data?.count !== undefined) {
                          setFlowCounts(prev => ({ ...prev, [envId]: data.count }))
                        } else if (data?.requiresAuth) {
                          setFlowCounts(prev => ({ ...prev, [envId]: -1 }))
                        }
                      })
                      .catch((err) => {
                        console.error('[Flows] Failed to fetch count:', err)
                      })
                  }
                  return null
                })()}
                
                {hasDataverse && (() => {
                  const counts = envResourceCounts[envId]
                  
                  if (counts) {
                    return (
                      <>
                        {counts.canvasApps !== undefined && counts.canvasApps > 0 && (
                          <span 
                            onClick={async (e) => {
                              e.stopPropagation()
                              await modalLoaders.loadAppsModal(envId, setAppsModal)
                            }}
                            className="inline-block px-2 py-0.5 text-xs font-medium bg-portal-accent-teal-solid text-white rounded whitespace-nowrap w-fit cursor-pointer hover:opacity-80 transition-opacity" 
                            title="Canvas Apps - Click to view"
                          >
                            📱 {counts.canvasApps} {counts.canvasApps === 1 ? 'Canvas App' : 'Canvas Apps'}
                          </span>
                        )}
                        {counts.modelDrivenApps !== undefined && counts.modelDrivenApps > 0 && (
                          <span 
                            onClick={async (e) => {
                              e.stopPropagation()
                              await modalLoaders.loadAppsModal(envId, setAppsModal)
                            }}
                            className="inline-block px-2 py-0.5 text-xs font-medium bg-portal-accent-purple-solid text-white rounded whitespace-nowrap w-fit cursor-pointer hover:opacity-80 transition-opacity" 
                            title="Model-Driven Apps - Click to view"
                          >
                            🎯 {counts.modelDrivenApps} {counts.modelDrivenApps === 1 ? 'Model-Driven App' : 'Model-Driven Apps'}
                          </span>
                        )}
                        {counts.agents !== undefined && counts.agents > 0 && (
                          <span 
                            onClick={async (e) => {
                              e.stopPropagation()
                              try {
                                const apiInstanceUrl = props.linkedEnvironmentMetadata.instanceApiUrl || props.linkedEnvironmentMetadata.instanceUrl
                                const botsJson = await fetchJson(`/api/power-platform/dataverse/bots?instanceUrl=${encodeURIComponent(apiInstanceUrl)}`)
                                const bots = Array.isArray(botsJson?.value) ? botsJson.value : []
                                const sorted = bots.sort((a: any, b: any) => (a?.name || '').localeCompare(b?.name || ''))
                                setBotsModal({ open: true, items: sorted, title: 'Copilot Studio Agents', error: null, environmentId: envId, instanceUrl: apiInstanceUrl })
                              } catch (e: any) {
                                setBotsModal({ open: true, items: [], title: 'Copilot Studio Agents', error: e.message, environmentId: envId, instanceUrl: null })
                              }
                            }}
                            className="inline-block px-2 py-0.5 text-xs font-medium bg-pink-600 text-white rounded whitespace-nowrap w-fit cursor-pointer hover:opacity-80 transition-opacity" 
                            title="Agents - Click to view"
                          >
                            🤖 {counts.agents} {counts.agents === 1 ? 'Agent' : 'Agents'}
                          </span>
                        )}
                        {/* Environment Apps button - always show */}
                        <span 
                          onClick={async (e) => {
                            e.stopPropagation()
                            setTenantAppsModal({ open: true, items: [], title: 'Environment Apps', loading: true, error: null, environmentId: envId })
                            try {
                              const response = await fetch(`/api/power-platform/tenant-apps?environmentId=${encodeURIComponent(envId)}`)
                              const data = await response.json()
                              
                              if (!response.ok) {
                                setTenantAppsModal({ open: true, items: [], title: 'Environment Apps', loading: false, error: data.error || 'Failed to fetch tenant apps', environmentId: envId })
                                return
                              }
                              
                              const items = Array.isArray(data?.value) ? data.value : []
                              setTenantAppsModal({ open: true, items, title: 'Environment Apps', loading: false, error: null, environmentId: envId })
                            } catch (err: any) {
                              setTenantAppsModal({ open: true, items: [], title: 'Environment Apps', loading: false, error: err.message, environmentId: envId })
                            }
                          }}
                          className="inline-block px-2 py-0.5 text-xs font-medium bg-portal-accent-indigo-solid text-white rounded whitespace-nowrap w-fit cursor-pointer hover:opacity-80 transition-opacity" 
                          title="Environment Apps - Click to view"
                        >
                          📦 Environment Apps
                        </span>
                      </>
                    )
                  }
                  
                  return null
                })()}
              
                <ChevronDownIcon
                  className={`h-5 w-5 ${textColorClass} flex-shrink-0 transition-transform duration-200 ${isExpanded ? 'rotate-180' : 'rotate-0'} mt-2`}
                  aria-hidden
                  title={isExpanded ? 'Click to collapse details' : 'Click to expand details'}
                />
              </div>
            </div>
          </div>
          
          {/* Bottom section with storage bars - will be pushed to bottom by justify-between */}
          {!isExpanded && (() => {
            if (!hasDataverse) {
              return (
                <div className="pb-2 flex items-end">
                  <span className={`${textColorClass} text-xs italic`}>No Dataverse</span>
                </div>
              )
            }
            
            if (storageData.length > 0) {
              return (
                <EnvironmentStorageBars 
                  storageData={storageData}
                  globalMaxStorage={globalMaxStorage}
                  textColorClass={textColorClass}
                  formatBytes={formatBytes}
                />
              )
            }
            
            // Render empty placeholder to maintain consistent card height
            return (
              <div className="pb-2" />
            )
          })()}
        </button>

        {isExpanded && (
          <div id={`env-details-${envKey}`} className="bg-white/95 dark:bg-(--portal-standard-panel)/70 p-6">
            {/* Navigation Menu for Environment Sections */}
            <div className="mb-6">
              <div className="border-b border-(--portal-standard-border)">
                <nav className="flex flex-wrap gap-2 -mb-px">
                  {[
                    { id: 'overview', label: 'Overview', icon: '📊', color: 'green', tooltip: 'View general environment information' },
                    { id: 'governance', label: 'Governance & Protection', icon: '🛡️', color: 'blue', show: (props.governanceConfiguration?.protectionLevel === 'Standard' || props.protectionStatus || props.retentionDetails || props.cluster?.category), tooltip: 'Manage environment governance, protection, and compliance settings' },
                    { id: 'resources', label: 'Resources', icon: '🔧', color: 'purple', show: props.linkedEnvironmentMetadata, tooltip: 'View linked resources and metadata' },
                    { id: 'settings', label: 'Settings', icon: '⚙️', color: 'blue', tooltip: 'View Dataverse organization settings (organizations table)' },
                  ].filter(section => section.show !== false).map((section) => {
                    const isActive = (envSelectedSection[envKey] || 'overview') === section.id
                    const colorClasses = {
                      green: isActive 
                        ? 'bg-(--portal-standard-success-bg) border-(--portal-standard-success-text) text-(--portal-standard-success-text)' 
                        : 'bg-(--portal-standard-success-bg) border-(--portal-standard-success-text)/30 text-(--portal-standard-success-text) hover:bg-(--portal-standard-success-bg)',
                      blue: isActive 
                        ? 'bg-(--portal-standard-info-bg) border-(--portal-standard-info-text) text-(--portal-standard-info-text)' 
                        : 'bg-(--portal-standard-info-bg) border-(--portal-standard-info-text)/30 text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg)',
                      purple: isActive 
                        ? 'bg-portal-accent-purple-bg border-portal-accent-purple-border text-portal-accent-purple-fg' 
                        : 'bg-portal-accent-purple-bg border-portal-accent-purple-border text-portal-accent-purple-fg hover:bg-black/5 dark:hover:bg-white/10'
                    }
                    return (
                      <button
                        key={section.id}
                        onClick={async () => {
                          setEnvSelectedSection(prev => ({ ...prev, [envKey]: section.id }))
                        }}
                        title={section.tooltip}
                        className={`px-4 py-2 text-sm font-medium border-b-2 rounded-t-lg transition-colors flex items-center gap-2 ${colorClasses[section.color as keyof typeof colorClasses]}`}
                      >
                        <span>{section.icon}</span>
                        <span>{section.label}</span>
                      </button>
                    )
                  })}
                </nav>
              </div>
            </div>

            {/* Section Content */}
            {(() => {
              const currentSection = envSelectedSection[envKey] || 'overview'
              
              if (currentSection === 'overview') {
                return (
                  <EnvironmentOverviewSection
                    environment={environment}
                    props={props}
                    envKey={envKey}
                    orgData={envTransient[envKey]?.orgData}
                    storageData={storageData}
                    environmentManagementSettings={
                      envTransient[envKey]?.detail?.environmentManagementSettings ||
                      envTransient[envKey]?.environmentManagementSettings ||
                      null
                    }
                  />
                )
              }
              
              if (currentSection === 'governance') {
                return (
                  <EnvironmentGovernanceSection
                    environment={environment}
                    props={props}
                    envKey={envKey}
                    managedEnvOps={managedEnvOps}
                    envStateOps={envStateOps}
                    backupOps={backupOps}
                    failoverOps={failoverOps}
                    restoreOps={restoreOps}
                    copyOps={copyOps}
                    resetOps={resetOps}
                    deleteEnvOps={deleteEnvOps}
                    backupsList={backupsList}
                    showBackups={showBackups}
                    setShowBackups={setShowBackups}
                    handleEnableManagedEnvironment={handleEnableManagedEnvironment}
                    handleDisableManagedEnvironment={handleDisableManagedEnvironment}
                    handleEnableEnvironment={handleEnableEnvironment}
                    handleDisableEnvironment={handleDisableEnvironment}
                    handleCreateBackup={handleCreateBackup}
                    handleGetBackups={handleGetBackups}
                    handleForceFailover={handleForceFailover}
                    handleRestoreEnvironment={handleRestoreEnvironment}
                    handleCopyEnvironment={handleCopyEnvironment}
                    handleResetEnvironment={handleResetEnvironment}
                    handleDeleteEnvironment={handleDeleteEnvironment}
                    formatRetentionPeriod={formatRetentionPeriod}
                    canDelete={canDelete}
                    session={session}
                  />
                )
              }

              if (currentSection === 'settings') {
                const hasDataverse = props.databaseType && String(props.databaseType).toLowerCase() === 'commondataservice'
                return (
                  <EnvironmentSettingsSection
                    hasDataverse={!!hasDataverse}
                    orgData={envTransient[envKey]?.orgData}
                    environmentManagementSettings={envTransient[envKey]?.environmentManagementSettings ?? null}
                  />
                )
              }
              
              return null
            })()}

            {/* Resources Section */}
            {(() => {
              const currentSection = envSelectedSection[envKey] || 'overview'
              
              if (currentSection === 'resources') {
                return (
                  <div className="mb-6">
                    <h4 className="text-xl font-semibold text-(--portal-standard-text) mb-4 flex items-center gap-2">
                      <span>🔧</span>
                      <span>Environment Resources</span>
                    </h4>
                    
                    {/* Resource Categories */}
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {/* Solutions */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadSolutionsModal(props.linkedEnvironmentMetadata.instanceUrl, setSolutionsModal)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-slate-50 to-slate-100 dark:from-slate-800 dark:to-slate-900 border border-(--portal-standard-border) hover:border-(--portal-standard-border) transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">📦</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Solutions</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">View and manage solutions</div>
                      </button>

                      {/* Agents */}
                      <button
                        type="button"
                        onClick={async () => {
                          const instanceUrl = props.linkedEnvironmentMetadata.instanceUrl
                          const apiInstanceUrl = props.linkedEnvironmentMetadata.instanceApiUrl || instanceUrl
                          await modalLoaders.loadBotsModal(instanceUrl, apiInstanceUrl, setBotsModal, fetchJson, envId)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-portal-accent-purple-bg to-portal-accent-purple-bg border border-portal-accent-purple-border hover:border-[color:var(--portal-standard-accent)] transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">🤖</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Agents</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Copilot Studio agents</div>
                      </button>

                      {/* Cloud Flows */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadFlowsModal(envId, setFlowsModal)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-portal-accent-cyan-bg to-portal-accent-cyan-bg border border-portal-accent-cyan-border hover:border-[color:var(--portal-standard-accent)] transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">⚡</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Cloud Flows</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Power Automate cloud flows</div>
                      </button>

                      {/* Desktop Flows */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadDesktopFlowsModal(envId, setFlowsModal)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-portal-accent-cyan-bg to-portal-accent-cyan-bg border border-portal-accent-cyan-border hover:border-[color:var(--portal-standard-accent)] transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">🖥️</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Desktop Flows</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Power Automate Desktop flows</div>
                      </button>

                      {/* Flows (Legacy) */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadFlowsLegacyModal(envId, setFlowsModal)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-portal-accent-cyan-bg to-portal-accent-cyan-bg border border-portal-accent-cyan-border hover:border-[color:var(--portal-standard-accent)] transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">⚡</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Flows (Legacy)</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Legacy API with lastModifiedTime</div>
                      </button>

                      {/* Power Apps */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadAppsModal(envId, setAppsModal)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-portal-accent-teal-bg to-portal-accent-teal-bg border border-portal-accent-teal-border hover:border-[color:var(--portal-standard-accent)] transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">📱</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Power Apps</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Canvas and model-driven apps</div>
                      </button>

                      {/* Connectors */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadConnectorsModal(envId, setConnectorsModal)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-portal-accent-purple-bg to-pink-50 dark:to-pink-900/30 border border-portal-accent-purple-border hover:border-[color:var(--portal-standard-accent)] transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">🔌</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Connectors</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Connector List</div>
                      </button>

                      {/* Power Pages */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadPowerPagesModal(envId, setPowerPagesModal)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-orange-50 to-amber-50 dark:from-orange-900/30 dark:to-amber-900/30 border border-(--portal-standard-warning-text)/30 hover:border-(--portal-standard-warning-text) transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">🌐</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Power Pages</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Power Pages websites</div>
                      </button>

                      {/* Teams */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadTeamsModal(
                            envKey,
                            props.linkedEnvironmentMetadata.instanceUrl,
                            setTeamsModal,
                            setEnvTransient,
                            fetchJson
                          )
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-emerald-50 to-emerald-100 dark:from-emerald-900/30 dark:to-emerald-800/30 border border-(--portal-standard-success-text)/30 hover:border-(--portal-standard-success-text) transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">👥</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Teams</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Dataverse teams and members</div>
                      </button>

                      {/* Tables */}
                      <button
                        type="button"
                        onClick={async () => {
                          await modalLoaders.loadTablesModal(
                            envKey,
                            props.linkedEnvironmentMetadata.instanceUrl,
                            envId ? (envId.startsWith('Default-') ? envId.slice('Default-'.length) : envId) : null,
                            setTablesModal,
                            setEnvTransient,
                            fetchJson
                          )
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-blue-50 to-blue-100 dark:from-blue-900/30 dark:to-blue-800/30 border border-(--portal-standard-info-text)/30 hover:border-(--portal-standard-info-text) transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">📋</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Tables</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Dataverse tables and schemas</div>
                      </button>

                      {/* Conversation Transcripts */}
                      <button
                        type="button"
                        onClick={() => {
                          setConversationModal({ open: true, items: [], title: 'Conversation Transcripts', loading: true, error: null, instanceUrl: props.linkedEnvironmentMetadata.instanceUrl })
                          fetchConversationTranscripts(props.linkedEnvironmentMetadata.instanceUrl)
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-portal-accent-teal-bg to-portal-accent-teal-bg border border-portal-accent-teal-border hover:border-[color:var(--portal-standard-accent)] transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">💬</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Transcripts</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Copilot Studio Transcripts</div>
                      </button>

                      {/* Dataverse Auditing */}
                      <button
                        type="button"
                        onClick={async () => {
                          setAuditModal({ open: true, items: [], title: 'Dataverse Auditing', loading: true, error: null, instanceUrl: props.linkedEnvironmentMetadata.instanceUrl, nextToken: null })
                          try {
                            // Fields per Dataverse Web API audit EntityType schema:
                            // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/auditing/retrieve-audit-data?tabs=webapi
                            // Note: attributemask is excluded (docs say "Don't use this data")
                            // Only userid OR callinguserid can be expanded (not both simultaneously)
                            const params = new URLSearchParams({
                              instanceUrl: props.linkedEnvironmentMetadata.instanceUrl,
                              entitySet: 'audits',
                              '$select': 'auditid,createdon,action,operation,objecttypecode,_objectid_value,_userid_value,_callinguserid_value,transactionid,useradditionalinfo',
                              '$expand': 'userid($select=fullname,domainname)',
                              '$orderby': 'createdon desc',
                              '$top': '100',
                              includeAnnotations: 'true',
                            })
                            const json = await fetchJson(`/api/power-platform/dataverse/query?${params.toString()}`)
                            const items = Array.isArray(json?.value) ? json.value : []
                            setAuditModal({ open: true, items, title: `Dataverse Auditing (${items.length} records)`, loading: false, error: null, instanceUrl: props.linkedEnvironmentMetadata.instanceUrl, nextToken: json?.next ?? null })
                          } catch (e: any) {
                            setAuditModal({ open: true, items: [], title: 'Dataverse Auditing', loading: false, error: e.message, instanceUrl: props.linkedEnvironmentMetadata.instanceUrl, nextToken: null })
                          }
                        }}
                        className="group p-6 rounded-lg bg-gradient-to-br from-amber-50 to-amber-100 dark:from-amber-900/30 dark:to-amber-800/30 border border-(--portal-standard-warning-text)/30 hover:border-(--portal-standard-warning-text) transition-all duration-200 hover:shadow-lg text-left"
                      >
                        <div className="flex items-center gap-3 mb-2">
                          <div className="text-3xl">🔍</div>
                          <div className="text-lg font-semibold text-(--portal-standard-text)">Auditing</div>
                        </div>
                        <div className="text-sm text-(--portal-standard-muted)">Dataverse audit logs</div>
                      </button>
                    </div>
                  </div>
                )
              }
              
              return null
            })()}

            {/* Connected Groups Section */}
            {props.connectedGroups && Array.isArray(props.connectedGroups) && props.connectedGroups.length > 0 && (
              <div className="mb-6">
                <h4 className="text-lg font-semibold text-(--portal-standard-text) mb-3">Connected Microsoft 365 Groups</h4>
                <div className="space-y-2">
                  {props.connectedGroups.map((group: any, idx: number) => (
                    <div key={idx} className="p-3 bg-(--portal-standard-surface) rounded border border-(--portal-standard-border)">
                      <div className="text-sm text-(--portal-standard-text)">{group.displayName || group.id || 'Unnamed Group'}</div>
                      {group.id && (
                        <div className="text-xs text-(--portal-standard-muted) mt-1 font-mono">{group.id}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {props.linkedEnvironmentMetadata && (envSelectedSection[envKey] || 'overview') === 'overview' && (
              <div className="mb-6">
                <h4 className="text-lg font-semibold text-(--portal-standard-text) mb-3">Dataverse Organization</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {props.linkedEnvironmentMetadata.domainName && (
                    <div>
                      <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Business Unit</div>
                      <div className="text-base font-normal text-(--portal-standard-text) break-all">{props.linkedEnvironmentMetadata.domainName}</div>
                    </div>
                  )}
                  {props.linkedEnvironmentMetadata.resourceId && (
                    <div>
                      <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Organization ID</div>
                      <div className="text-sm font-mono text-(--portal-standard-text) break-all">{props.linkedEnvironmentMetadata.resourceId}</div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
