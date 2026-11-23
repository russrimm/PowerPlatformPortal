/**
 * Environment Overview Section Component
 * Displays environment details and storage consumption
 */

import { formatBytes } from '../utils/formatters'
import DateTime from '@/app/components/DateTime'

interface StorageData {
  type: string
  actual: number
  unit?: string
  displayName: string
}

interface OrgData {
  accessDenied?: boolean
  reason?: string
  sqlaccessgroupid?: string
  sqlaccessgroupname?: string
  version?: string
}

interface EnvironmentOverviewSectionProps {
  environment: any
  props: any
  envKey: string
  orgData: OrgData | null | undefined
  storageData: StorageData[]
  environmentManagementSettings?: Record<string, unknown> | null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toManagementSettingsSummary(
  settings: Record<string, unknown> | null | undefined
): { id?: string; values: Record<string, unknown> | null } {
  if (!settings || !isPlainObject(settings)) {
    return { id: undefined, values: null }
  }

  const id = typeof settings.id === 'string' ? settings.id : undefined
  const values = isPlainObject(settings.properties)
    ? (settings.properties as Record<string, unknown>)
    : settings

  return {
    id,
    values,
  }
}

export function EnvironmentOverviewSection({
  environment,
  props,
  orgData,
  storageData,
  environmentManagementSettings,
}: EnvironmentOverviewSectionProps) {
  const managementSettings = toManagementSettingsSummary(environmentManagementSettings)
  const managementSettingEntries = managementSettings.values
    ? Object.entries(managementSettings.values)
      .filter(([key]) => key !== 'id' && !key.startsWith('@odata'))
      .slice(0, 6)
    : []

  return (
    <div className="mb-6">
      <h4 className="text-xl font-semibold text-(--portal-standard-text) mb-4 flex items-center gap-2">
        <span>📊</span>
        <span>Environment Overview</span>
      </h4>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        {props.linkedEnvironmentMetadata?.instanceUrl && (
          <div>
            <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Environment URL</div>
            <a 
              href={props.linkedEnvironmentMetadata.instanceUrl} 
              target="_blank" 
              rel="noopener noreferrer"
              className="text-base text-(--portal-standard-info-text) hover:underline break-all"
            >
              {props.linkedEnvironmentMetadata.instanceUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}
            </a>
          </div>
        )}
        <div>
          <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Environment Type</div>
          <div className="text-base text-(--portal-standard-text)">{props.environmentSku || 'N/A'}</div>
        </div>
        <div>
          <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Azure Region</div>
          <div className="text-base text-(--portal-standard-text)">{props.azureRegion || environment.location || 'N/A'}</div>
        </div>
        <div>
          <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Dataverse Database</div>
          <div className="text-base text-(--portal-standard-text)">
            {props.databaseType && String(props.databaseType).toLowerCase() === 'commondataservice' ? 'Yes' : 'No'}
          </div>
        </div>
        <div>
          <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Created</div>
          <div className="text-base text-(--portal-standard-text)">
            <DateTime value={props.createdTime} mode="date" fallback="N/A" />
          </div>
        </div>
        {props.createdBy?.displayName && (
          <div>
            <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Created By</div>
            <div className="text-base text-(--portal-standard-text)">{props.createdBy.displayName}</div>
          </div>
        )}
        <div>
          <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Environment ID</div>
          <div className="text-base font-mono text-(--portal-standard-text) break-all">{environment.name || environment.id || 'N/A'}</div>
        </div>
        <div>
          <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Security Group</div>
          {(() => {
            if (orgData?.accessDenied) {
              return <div className="text-base text-(--portal-standard-warning-text) italic">⚠️ Access denied - not a member</div>
            } else if (orgData?.sqlaccessgroupid) {
              return (
                <div>
                  {orgData.sqlaccessgroupname && (
                    <div className="text-base text-(--portal-standard-text)">{orgData.sqlaccessgroupname}</div>
                  )}
                  <div className="text-base font-mono text-(--portal-standard-muted) break-all mt-1">{orgData.sqlaccessgroupid}</div>
                </div>
              )
            } else if (props.securityGroupId) {
              return <div className="text-base font-mono text-(--portal-standard-text) break-all">{props.securityGroupId}</div>
            }
            return <div className="text-base text-(--portal-standard-muted) italic">None (Open Access)</div>
          })()}
        </div>
        {(() => {
          const version = orgData?.accessDenied ? null : (orgData?.version || props.linkedEnvironmentMetadata?.version)
          if (version) {
            return (
              <div>
                <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Dataverse Version</div>
                <div className="text-base text-(--portal-standard-text)">{version}</div>
              </div>
            )
          }
          return null
        })()}
        {(() => {
          // Only show State field if environment is Disabled
          const runtimeState = props.properties?.states?.runtime?.id || props.states?.runtime?.id
          
          if (runtimeState === 'Disabled') {
            return (
              <div>
                <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">State</div>
                <div className="inline-block px-3 py-1 text-sm font-medium bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) rounded">
                  Disabled
                </div>
              </div>
            )
          }
          return null
        })()}
        {managementSettings.values && (
          <div className="md:col-span-2">
            <div className="text-sm font-medium text-(--portal-standard-muted) mb-1">Environment Management Settings</div>
            <div className="text-base text-(--portal-standard-text)">
              Available ({Object.keys(managementSettings.values).length} fields)
            </div>
            {managementSettings.id && (
              <div className="text-xs font-mono text-(--portal-standard-muted) break-all mt-1">{managementSettings.id}</div>
            )}
            {managementSettingEntries.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {managementSettingEntries.map(([key, value]) => {
                  const renderedValue =
                    value == null
                      ? 'N/A'
                      : typeof value === 'boolean'
                        ? (value ? 'Yes' : 'No')
                        : typeof value === 'object'
                          ? 'Object'
                          : String(value)

                  return (
                    <span
                      key={key}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs border border-(--portal-standard-border) text-(--portal-standard-text) bg-(--portal-standard-surface)"
                    >
                      <span className="font-medium">{key}:</span>
                      <span>{renderedValue}</span>
                    </span>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
      
      {/* Storage Consumption Section */}
      {(() => {
        const hasDataverse = props.databaseType && String(props.databaseType).toLowerCase() === 'commondataservice'
        
        if (!hasDataverse || storageData.length === 0) {
          return null
        }
        
        // Calculate max storage for THIS environment only (not global)
        // Find the highest value among the 3 storage types and add 10GB buffer
        const maxStorageInEnv = Math.max(...storageData.map(item => item.actual), 0)
        const bufferMB = 10 * 1024 // 10GB in MB
        const localMaxStorage = maxStorageInEnv + bufferMB
        
        return (
          <div className="mt-6">
            <h5 className="text-lg font-semibold text-(--portal-standard-text) mb-4">💾 Storage Consumption</h5>
            <div className="space-y-3">
              {storageData.map((item, idx) => {
                // Calculate percentage based on local max (within this environment)
                const percentage = localMaxStorage > 0 ? (item.actual / localMaxStorage) * 100 : 0
                
                return (
                  <div key={idx} className="flex items-center gap-3" title={`${item.displayName} Storage: ${formatBytes(item.actual, item.unit)} used`}>
                    <span className="text-sm font-medium text-(--portal-standard-text) w-24 flex-shrink-0">{item.displayName}</span>
                    <div className="flex-1 flex items-center gap-3">
                      <div className="flex-1 bg-(--portal-standard-border)/50 rounded-full h-3 overflow-hidden">
                        <div 
                          className="bg-(--portal-standard-action) dark:bg-blue-400 h-full transition-all duration-300 cursor-help border-r border-(--portal-standard-info-text)/30 dark:border-blue-300/30"
                          style={{ width: `${Math.min(percentage, 100)}%`, minWidth: item.actual > 0 ? '8px' : '0px' }}
                          title={`${item.displayName}: ${formatBytes(item.actual, item.unit)} (relative to max in this environment)`}
                        />
                      </div>
                      <span className="text-sm text-(--portal-standard-text) w-28 text-right flex-shrink-0">
                        {formatBytes(item.actual, item.unit)}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })()}
    </div>
  )
}
