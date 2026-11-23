/**
 * Environment Settings Section
 * Displays environment management settings (from Power Platform API) and
 * Dataverse organization data (from the organizations table).
 */

import { AuditingSettingsSection } from './AuditingSettingsSection'
import { formatAbsoluteDateTime } from '@/lib/time'

const IP_SECURITY_FIELDS = new Set([
  'EnableIpBasedStorageAccessSignatureRule',
  'LoggingEnabledForIpBasedStorageAccessSignature',
])

interface EnvironmentSettingsSectionProps {
  hasDataverse: boolean
  orgData: any
  environmentManagementSettings?: Record<string, unknown> | null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatValue(value: unknown): string {
  if (value == null) return 'N/A'
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'

  // Dates often come back as ISO strings; leave formatting to caller.
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function formatDate(value: unknown): string {
  if (typeof value !== 'string') return 'N/A'
  return formatAbsoluteDateTime(value)
}

export function EnvironmentSettingsSection({ hasDataverse, orgData, environmentManagementSettings }: EnvironmentSettingsSectionProps) {
  const allEntries = (() => {
    if (!hasDataverse || !orgData || orgData?.accessDenied) return []
    if (!isPlainObject(orgData)) return []

    return Object.entries(orgData)
      .filter(([key]) => !key.startsWith('@odata'))
      .sort(([a], [b]) => a.localeCompare(b))
  })()

  return (
    <div className="mb-6">
      <h4 className="text-xl font-semibold text-(--portal-standard-text) mb-4 flex items-center gap-2">
        <span>⚙️</span>
        <span>Settings</span>
      </h4>

      {/* Environment Management Settings (Power Platform API) */}
      {environmentManagementSettings && Object.keys(environmentManagementSettings).length > 0 && (
        <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden mb-6">
          <div className="px-4 py-3 bg-(--portal-standard-surface)">
            <div className="text-sm font-medium text-(--portal-standard-text)">Environment Management Settings</div>
            <div className="text-xs text-(--portal-standard-muted) mt-0.5">Source: Power Platform environment settings API</div>
          </div>
          <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
            {Object.entries(environmentManagementSettings)
              .filter(([key]) => !key.startsWith('@odata'))
              .sort(([a], [b]) => {
                // Highlight IP security fields at the top
                const aIp = IP_SECURITY_FIELDS.has(a)
                const bIp = IP_SECURITY_FIELDS.has(b)
                if (aIp && !bIp) return -1
                if (!aIp && bIp) return 1
                return a.localeCompare(b)
              })
              .map(([key, value]) => {
                const isIpField = IP_SECURITY_FIELDS.has(key)
                const formatted = formatValue(value)
                const isBool = typeof value === 'boolean'
                return (
                  <div
                    key={key}
                    className={isIpField ? 'col-span-1 md:col-span-2 p-3 rounded-lg border border-(--portal-standard-info-text)/30 bg-(--portal-standard-info-bg)' : ''}
                  >
                    <div className={`text-xs font-medium break-all ${isIpField ? 'text-(--portal-standard-info-text)' : 'text-(--portal-standard-muted)'}`}>
                      {key}
                    </div>
                    <div className={`text-sm break-all mt-0.5 ${
                      isBool
                        ? value
                          ? 'font-semibold text-(--portal-standard-success-text)'
                          : 'font-semibold text-(--portal-standard-muted)'
                        : 'text-(--portal-standard-text)'
                    }`}>
                      {formatted}
                    </div>
                  </div>
                )
              })}
          </div>
        </div>
      )}

      {!hasDataverse && (
        <div className="text-sm text-(--portal-standard-muted) italic">No Dataverse available for this environment.</div>
      )}

      {hasDataverse && !orgData && (
        <div className="text-sm text-(--portal-standard-muted) italic">Organization settings not available.</div>
      )}

      {hasDataverse && orgData?.accessDenied && (
        <div className="p-4 bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 rounded-md">
          <div className="text-sm font-medium text-(--portal-standard-warning-text)">Access denied</div>
          <div className="text-sm text-(--portal-standard-warning-text) mt-1">{formatValue(orgData.reason)}</div>
        </div>
      )}

      {hasDataverse && orgData && !orgData?.accessDenied && (
        <>
          <AuditingSettingsSection orgData={orgData} />
          <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">
          <div className="px-4 py-3 bg-(--portal-standard-surface)">
            <div className="text-sm font-medium text-(--portal-standard-text)">Dataverse Organization (all returned fields)</div>
            <div className="text-xs text-(--portal-standard-muted) mt-0.5">Source: `organizations` table</div>
          </div>

          <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
            {allEntries.map(([key, value]) => {
              const isDateKey = key === 'createdon' || key === 'modifiedon'
              const formatted = isDateKey ? formatDate(value) : formatValue(value)
              const valueClass = typeof value === 'object' && value !== null
                ? 'text-sm font-mono whitespace-pre-wrap'
                : 'text-sm'

              return (
                <div key={key}>
                  <div className="text-xs font-medium text-(--portal-standard-muted) break-all">{key}</div>
                  <div className={`${valueClass} text-(--portal-standard-text) break-all`}>{formatted}</div>
                </div>
              )
            })}
          </div>
        </div>
        </>
      )}

    </div>
  )
}
