'use client'

import ResourceCountBadges from './components/ResourceCountBadges'
import type { AppsModalState, BotsModalState, FlowCounts, FlowsModalState } from './hooks/useModalStates'

interface RuntimeState {
  id?: string
}

interface States {
  runtime?: RuntimeState
}

interface ProtectionStatus {
  keyManagedBy?: string
}

interface GovernanceConfiguration {
  protectionLevel?: string
}

interface Cluster {
  category?: string
}

interface EnvironmentProperties {
  states?: States
}

interface LinkedEnvironmentMetadata {
  instanceUrl?: string
  instanceApiUrl?: string
  [key: string]: unknown
}

interface EnvironmentProps {
  displayName?: string
  environmentSku?: string
  governanceConfiguration?: GovernanceConfiguration
  cluster?: Cluster
  properties?: EnvironmentProperties
  states?: States
  protectionStatus?: ProtectionStatus
  databaseType?: string | number
  linkedEnvironmentMetadata?: LinkedEnvironmentMetadata
}

interface Environment {
  name: string
  id?: string
}

interface EnvResourceCounts {
  [envId: string]: {
    canvasApps?: number
    modelDrivenApps?: number
    agents?: number
    flows?: number
  }
}

interface EnvironmentCardHeaderProps {
  props: EnvironmentProps
  environment: Environment
  isDefaultEnv: boolean
  textColorClass: string
  flowCounts: FlowCounts
  envResourceCounts: EnvResourceCounts
  setFlowCounts: React.Dispatch<React.SetStateAction<FlowCounts>>
  setFlowsModal: (modal: FlowsModalState) => void
  setAppsModal: (modal: AppsModalState) => void
  setBotsModal: (modal: BotsModalState) => void
  fetchJson: <T = unknown>(url: string, options?: RequestInit) => Promise<T>
}

/**
 * Environment card header component
 * Displays environment name, badges (type, state, managed, etc.), and resource counts
 */
export function EnvironmentCardHeader({ 
  props, 
  environment,
  isDefaultEnv,
  textColorClass,
  flowCounts,
  envResourceCounts,
  setFlowCounts,
  setFlowsModal,
  setAppsModal,
  setBotsModal,
  fetchJson
}: EnvironmentCardHeaderProps) {
  // Get environment ID - ensure Default environments keep their "Default-" prefix
  let envId = environment.name || environment.id || ''
  if (isDefaultEnv && envId && !envId.startsWith('Default-')) {
    envId = `Default-${envId}`
  }

  const hasDataverse = !!(props.databaseType && String(props.databaseType).toLowerCase() === 'commondataservice')

  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-3">
          <h3 className={`text-base font-bold ${textColorClass} truncate`}>{props.displayName || environment.name}</h3>
        </div>
        {/* Environment metadata badges - organized in columns */}
        <div className="mt-1 flex gap-2">
          {/* Left column: Environment type, state, Managed, and Early Release */}
          <div className="flex flex-wrap gap-1 items-start">
            {props.environmentSku && (
              <span 
                className={`inline-block px-2 py-0.5 text-xs font-medium ${isDefaultEnv ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900' : 'bg-white text-(--portal-standard-text)'} rounded-full whitespace-nowrap w-fit`}
                title={`Environment Type: ${props.environmentSku}${isDefaultEnv ? ' (Default Environment)' : ''}`}
              >
                {props.environmentSku}
              </span>
            )}
            {props.governanceConfiguration?.protectionLevel === 'Standard' && (
              <span className="inline-block px-2 py-0.5 text-xs font-medium bg-(--portal-standard-action) text-white rounded-full whitespace-nowrap w-fit" title="Managed Environment with enhanced governance (Protection Level: Standard)">
                🛡️ Managed
              </span>
            )}
            {props.cluster?.category === 'FirstRelease' && (
              <span className="inline-block px-2 py-0.5 text-xs font-medium bg-(--portal-standard-action) text-white rounded-full whitespace-nowrap w-fit" title="Early Release (First Release)">
                🔄 Early Release
              </span>
            )}
            {/* Runtime State Badge */}
            {(() => {
              const runtimeState = props.properties?.states?.runtime?.id || props.states?.runtime?.id
              if (runtimeState === 'Disabled') {
                return (
                  <span className="inline-block px-2 py-0.5 text-xs font-medium bg-red-600 text-white rounded-full whitespace-nowrap w-fit" title="Environment is disabled">
                    ⏸ Disabled
                  </span>
                )
              } else if (runtimeState === 'Running') {
                return (
                  <span className="inline-block px-2 py-0.5 text-xs font-medium bg-green-600 text-white rounded-full whitespace-nowrap w-fit" title="Environment is running">
                    ▶ Running
                  </span>
                )
              }
              return null
            })()}
            {props.protectionStatus?.keyManagedBy === 'Customer' && (
              <span className="inline-block px-2 py-0.5 text-xs font-medium bg-portal-accent-purple-solid text-white rounded-full whitespace-nowrap w-fit" title="Customer-Managed Key">
                🔐 CMK
              </span>
            )}
          </div>
        </div>
      </div>
      
      {/* Resource count badges column (right side) */}
      <div className="min-w-0">
        <ResourceCountBadges
          envId={envId}
          hasDataverse={hasDataverse}
          flowCounts={flowCounts}
          envResourceCounts={envResourceCounts}
          props={props}
          setFlowCounts={setFlowCounts}
          setFlowsModal={setFlowsModal}
          setAppsModal={setAppsModal}
          setBotsModal={setBotsModal}
          fetchJson={fetchJson}
        />
      </div>
    </div>
  )
}
