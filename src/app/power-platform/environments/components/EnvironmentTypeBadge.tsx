'use client'


interface EnvironmentTypeBadgeProps {
  environmentSku?: string
  isDefaultEnv: boolean
}

/**
 * EnvironmentTypeBadge component
 * 
 * Displays a badge showing the environment type (Production, Sandbox, Trial, etc.)
 * with special styling for Default environments.
 * 
 * @param environmentSku - The environment SKU/type (Production, Sandbox, Trial, Developer, Teams, SubscriptionBasedTrial)
 * @param isDefaultEnv - Whether this is the default environment for the tenant
 */
export function EnvironmentTypeBadge({ environmentSku, isDefaultEnv }: EnvironmentTypeBadgeProps) {
  if (!environmentSku) {
    return null
  }

  return (
    <div className="mt-1">
      <span 
        className={`inline-block px-2 py-0.5 text-xs font-medium ${
          isDefaultEnv 
            ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900' 
            : 'bg-white text-(--portal-standard-text)'
        } rounded-full whitespace-nowrap w-fit`}
        title={`Environment Type: ${environmentSku}${isDefaultEnv ? ' (Default Environment)' : ''}`}
      >
        {environmentSku}
      </span>
    </div>
  )
}
