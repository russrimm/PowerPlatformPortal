'use client'

import { ENV_STYLES } from './envStyles'

interface Environment {
  id?: string
  name?: string
  properties?: {
    capacity?: CapacityItem[]
    displayName?: string
    environmentSku?: string
    isDefault?: boolean
    [key: string]: unknown
  }
  [key: string]: unknown
}

interface CapacityItem {
  capacityType?: string
  actualConsumption?: number
  capacityUnit?: string
  [key: string]: unknown
}

interface EnvTransientDetail {
  detail?: {
    properties?: {
      capacity?: CapacityItem[]
      displayName?: string
      environmentSku?: string
      isDefault?: boolean
      [key: string]: unknown
    }
    [key: string]: unknown
  }
}

interface EnvironmentCardProps {
  environment: Environment
  index: number
  envTransient: Record<string, EnvTransientDetail>
  expanded: Record<string, boolean>
  toggleExpanded: (key: string) => void
  ensureEnvDetails: (env: Environment) => Promise<void>
  isDevelopment: boolean
}

/**
 * Individual environment card component
 * Extracted from page.jsx to simplify the main component structure
 */
export function EnvironmentCard({ 
  environment, 
  index, 
  envTransient, 
  expanded, 
  toggleExpanded, 
  ensureEnvDetails,
  isDevelopment 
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
    console.log(`[ENV ${props.displayName || environment.name}] Capacity items:`, 
      props.capacity.map(c => ({ type: c.capacityType, actual: c.actualConsumption, unit: c.capacityUnit })))
  }

  // Extract storage data for visualization - include ALL capacity types
  const storageData: Array<{ type?: string; actual: number; unit?: string; displayName: string }> = []
  if (hasCapacity) {
    props.capacity.forEach(cap => {
      const type = String(cap.capacityType || '').toLowerCase()
      const actual = Number(cap.actualConsumption) || 0
      // Skip finops entries as they're not relevant storage metrics
      if (!type.includes('finops')) {
        storageData.push({
          type: cap.capacityType,
          actual,
          unit: cap.capacityUnit,
          displayName: (cap.capacityType || '').replace(/([A-Z])/g, ' $1').trim() // Convert camelCase to spaces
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

  return (
    <div key={environment.id || index} className="border border-(--portal-standard-border) rounded-lg overflow-hidden bg-(--portal-standard-panel)">
      {/* Dynamic gradient color from ENV_STYLES - cannot use static Tailwind classes */}
      {/* eslint-disable-next-line react/forbid-dom-props */}
      <div 
        className="min-h-full" 
        style={{ background: `linear-gradient(to right, ${bgColor}, ${bgColor})` }}
      >
        <button
          type="button"
          onClick={async () => { 
            await ensureEnvDetails(environment)
            toggleExpanded(envKey)
          }}
          aria-expanded={isExpanded ? 'true' : 'false'}
          aria-controls={`env-details-${envKey}`}
          className={`w-full ${isExpanded ? 'px-6 py-4' : 'px-4 py-3'} text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/60 cursor-pointer`}
        >
          {/* Card header content - to be extracted from main file */}
          <div>Card Header Content Here</div>
        </button>

        {isExpanded && (
          <div id={`env-details-${envKey}`} className="px-6 py-4 bg-white/5 backdrop-blur-sm">
            {/* Expanded content - to be extracted from main file */}
            <div>Expanded Content Here</div>
          </div>
        )}
      </div>
    </div>
  )
}
