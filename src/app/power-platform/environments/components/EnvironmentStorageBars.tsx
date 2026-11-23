'use client'


interface StorageItem {
  type: string
  actual: number
  unit?: string
  displayName: string
}

interface EnvironmentStorageBarsProps {
  storageData: StorageItem[]
  globalMaxStorage: number
  textColorClass: string
  formatBytes: (bytes: number, unit?: string) => string
}

/**
 * EnvironmentStorageBars component
 * 
 * Displays horizontal storage bars for each storage type in a collapsed environment card.
 * Shows Database, File, and Log storage with visual bars and formatted sizes.
 * 
 * @param storageData - Array of storage items to display
 * @param globalMaxStorage - Maximum storage value across all environments for scaling
 * @param textColorClass - Tailwind class for text color based on environment type
 * @param formatBytes - Function to format bytes into human-readable format
 */
export function EnvironmentStorageBars({
  storageData,
  globalMaxStorage,
  textColorClass,
  formatBytes
}: EnvironmentStorageBarsProps) {
  if (storageData.length === 0) {
    return <div className="pb-2" />
  }

  return (
    <div className="space-y-1.5 pb-2">
      {storageData.map((item, idx) => (
        <div 
          key={idx} 
          className="flex items-center gap-2" 
          title={`${item.displayName} Storage: ${formatBytes(item.actual, item.unit)} used`}
        >
          <span className={`${textColorClass} text-xs w-20 flex-shrink-0`}>
            {item.displayName}
          </span>
          <div className="flex-1 flex items-center gap-2">
            <div className="flex-1 bg-(--portal-standard-border)/50 rounded-full h-2.5 overflow-hidden">
              <div 
                className="bg-(--portal-standard-action) dark:bg-blue-400 h-full transition-all duration-300 cursor-help"
                style={{ 
                  width: `${Math.min((item.actual / globalMaxStorage) * 100, 100)}%`, 
                  minWidth: item.actual > 0 ? '8px' : '0px' 
                }}
                title={`${item.displayName}: ${formatBytes(item.actual, item.unit)} / ${formatBytes(globalMaxStorage, item.unit)} (${Math.round((item.actual / globalMaxStorage) * 100)}%)`}
              />
            </div>
          </div>
          <span className={`${textColorClass} text-xs w-24 text-right flex-shrink-0`}>
            {formatBytes(item.actual, item.unit)}
          </span>
        </div>
      ))}
    </div>
  )
}
