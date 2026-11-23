'use client'


interface EnvironmentProps {
  properties?: {
    states?: {
      runtime?: {
        id?: string
      }
    }
    governanceConfiguration?: {
      protectionLevel?: string
    }
    protectionStatus?: {
      keyManagedBy?: string
    }
    cluster?: {
      category?: string
    }
  }
  states?: {
    runtime?: {
      id?: string
    }
  }
  governanceConfiguration?: {
    protectionLevel?: string
  }
  protectionStatus?: {
    keyManagedBy?: string
  }
  cluster?: {
    category?: string
  }
}

interface EnvironmentStatusBadgesProps {
  props: EnvironmentProps
}

/**
 * EnvironmentStatusBadges component
 * 
 * Displays status badges for an environment including:
 * - Runtime state (Running/Disabled)
 * - Managed environment indicator
 * - Customer-Managed Key (CMK) indicator
 * - Early Release indicator
 * 
 * @param props - Environment properties containing status information
 */
export function EnvironmentStatusBadges({ props }: EnvironmentStatusBadgesProps) {
  const runtimeState = props.properties?.states?.runtime?.id || props.states?.runtime?.id
  const isManaged = props.governanceConfiguration?.protectionLevel === 'Standard' || 
                   props.properties?.governanceConfiguration?.protectionLevel === 'Standard'
  const hasCMK = props.protectionStatus?.keyManagedBy === 'Customer' ||
                 props.properties?.protectionStatus?.keyManagedBy === 'Customer'
  const isEarlyRelease = props.cluster?.category === 'FirstRelease' ||
                         props.properties?.cluster?.category === 'FirstRelease'

  return (
    <div className="flex flex-col gap-1 items-center flex-shrink-0 mt-7">
      {/* Runtime State Badge */}
      {runtimeState === 'Disabled' && (
        <span 
          className="inline-block px-2 py-0.5 text-xs font-medium bg-red-600 text-white rounded-full whitespace-nowrap" 
          title="Environment is disabled"
        >
          ⏸ Disabled
        </span>
      )}
      {runtimeState === 'Running' && (
        <span 
          className="inline-block px-2 py-0.5 text-xs font-medium bg-green-600 text-white rounded-full whitespace-nowrap" 
          title="Environment is running"
        >
          ▶ Running
        </span>
      )}
      
      {/* Managed Environment Badge */}
      {isManaged && (
        <span 
          className="inline-block px-2 py-0.5 text-xs font-medium bg-(--portal-standard-action) text-white rounded-full whitespace-nowrap" 
          title="Managed Environment with enhanced governance (Protection Level: Standard)"
        >
          🛡️ Managed
        </span>
      )}
      
      {/* Customer-Managed Key Badge */}
      {hasCMK && (
        <span 
          className="inline-block px-2 py-0.5 text-xs font-medium bg-portal-accent-purple-solid text-white rounded-full whitespace-nowrap" 
          title="Customer-Managed Key"
        >
          🔐 CMK
        </span>
      )}
      
      {/* Early Release Badge */}
      {isEarlyRelease && (
        <span 
          className="inline-block px-2 py-0.5 text-xs font-medium bg-(--portal-standard-action) text-white rounded-full whitespace-nowrap" 
          title="Early Release (First Release)"
        >
          🔄 Early Release
        </span>
      )}
    </div>
  )
}
