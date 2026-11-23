'use client'

import React, { useEffect, useState } from 'react'
import Link from 'next/link'

import AcpConnectorTable from '@/components/power-platform/acp/AcpConnectorTable'
import RemoveAcpDialog from '@/components/power-platform/acp/RemoveAcpDialog'
import { useConfirm } from '@/components/ui/use-confirm'
import { formatAbsoluteDateTime, formatCalendarDate } from '@/lib/time'
import {
  isConnectorManagementRuleSet,
  normalizeAllowedConnectorList,
} from '@/components/power-platform/acp/normalize'
import type { AllowedConnectorEntry } from '@/components/power-platform/acp/types'

interface EffectiveAcp {
  version?: string
  connectors: AllowedConnectorEntry[]
}

interface OperationState {
  loading: boolean
  error: string | null
  success?: string
}

interface BackupOperationState {
  loading: boolean
  error: string | null
  success: string | null
}

interface BackupInfo {
  id?: string
  label?: string
  backupPointDateTime?: string
  backupExpiryDateTime?: string
  createdBy?: {
    displayName?: string
  }
}

interface BackupListState {
  loading: boolean
  error: string | null
  backups?: BackupInfo[]
}

interface EnvironmentGovernanceSectionProps {
  environment: any
  props: any
  envKey: string
  managedEnvOps: Record<string, OperationState>
  envStateOps: Record<string, OperationState>
  backupOps: Record<string, BackupOperationState>
  failoverOps: Record<string, BackupOperationState>
  restoreOps: Record<string, BackupOperationState>
  copyOps: Record<string, BackupOperationState>
  resetOps: Record<string, BackupOperationState>
  deleteEnvOps: Record<string, OperationState>
  backupsList: Record<string, BackupListState>
  showBackups: Record<string, boolean>
  setShowBackups: (value: React.SetStateAction<Record<string, boolean>>) => void
  handleEnableManagedEnvironment: (envId: string, envName: string) => void
  handleDisableManagedEnvironment: (envId: string, envName: string) => void
  handleEnableEnvironment: (envId: string, envName: string) => void
  handleDisableEnvironment: (envId: string, envName: string) => void
  handleCreateBackup: (envId: string, envName: string, label?: string) => void
  handleGetBackups: (envId: string, envName: string) => void
  handleForceFailover: (envId: string, envName: string) => void
  handleRestoreEnvironment: (envId: string, envName: string, restorePointDateTime: string) => void
  handleCopyEnvironment: (envId: string, envName: string, targetEnvironmentId: string, copyType: 'MinimalCopy' | 'FullCopy') => void
  handleResetEnvironment: (envId: string, envName: string) => void
  handleDeleteEnvironment: (envId: string, envName: string) => void
  formatRetentionPeriod: (period: string) => string
  canDelete: (session: any) => boolean
  session: any
}

export function EnvironmentGovernanceSection({
  environment,
  props,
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
  session
}: EnvironmentGovernanceSectionProps) {
  const [restoreDateTime, setRestoreDateTime] = React.useState('')
  const [copyTargetId, setCopyTargetId] = React.useState('')
  const confirm = useConfirm()
  const [copyType, setCopyType] = React.useState<'MinimalCopy' | 'FullCopy'>('MinimalCopy')
  const envId = environment.name || environment.id

  // Rule assignments state
  const [ruleAssignments, setRuleAssignments] = useState<any[]>([])
  const [ruleAssignmentsLoading, setRuleAssignmentsLoading] = useState(false)
  const [ruleAssignmentsError, setRuleAssignmentsError] = useState<string | null>(null)
  const [removeAcpOpen, setRemoveAcpOpen] = useState(false)
  const [ruleAssignmentsRefresh, setRuleAssignmentsRefresh] = useState(0)

  useEffect(() => {
    if (!envId) return
    setRuleAssignmentsLoading(true)
    setRuleAssignmentsError(null)
    fetch(`/api/power-platform/governance/rule-based-policies/environments/${encodeURIComponent(envId)}/assignments`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json()
      })
      .then((data) => {
        setRuleAssignments(Array.isArray(data?.value) ? data.value : [])
      })
      .catch((err) => {
        setRuleAssignmentsError(err?.message ?? 'Failed to load rule assignments')
      })
      .finally(() => setRuleAssignmentsLoading(false))
  }, [envId, ruleAssignmentsRefresh])

  // For every assigned policy, resolve its ConnectorManagement rule set so the
  // environment page can show the connectors that are actually allowed here.
  const [effectiveAcp, setEffectiveAcp] = useState<Record<string, EffectiveAcp>>({})
  const [expandedAcp, setExpandedAcp] = useState<Record<string, boolean>>({})

  useEffect(() => {
    const policyIds = Array.from(
      new Set(
        ruleAssignments
          .map((assignment) => assignment?.policyId ?? assignment?.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      )
    )
    if (policyIds.length === 0) {
      setEffectiveAcp({})
      return
    }

    let cancelled = false
    Promise.all(
      policyIds.map(async (policyId) => {
        try {
          const res = await fetch(
            `/api/power-platform/governance/rule-based-policies/${encodeURIComponent(policyId)}`
          )
          if (!res.ok) return null
          const payload = await res.json()
          const policy = payload?.data && typeof payload.data === 'object' ? payload.data : payload
          const ruleSets = Array.isArray(policy?.ruleSets) ? policy.ruleSets : []
          const connectorRuleSet = ruleSets.find((ruleSet: { id?: string }) =>
            isConnectorManagementRuleSet(ruleSet?.id)
          )
          if (!connectorRuleSet) return null
          return [
            policyId,
            {
              version: connectorRuleSet.version,
              connectors: normalizeAllowedConnectorList(connectorRuleSet.inputs),
            },
          ] as const
        } catch {
          return null
        }
      })
    ).then((entries) => {
      if (cancelled) return
      const next: Record<string, EffectiveAcp> = {}
      for (const entry of entries) {
        if (entry) next[entry[0]] = entry[1]
      }
      setEffectiveAcp(next)
    })

    return () => {
      cancelled = true
    }
  }, [ruleAssignments])
  const envName = props.displayName || envId
  const isManaged = props.governanceConfiguration?.protectionLevel === 'Standard'
  const managedOp = managedEnvOps[envId] || { loading: false, error: null }
  const envStateOp = envStateOps[envId] || { loading: false, error: null }
  const isDisabled = props.properties?.states?.runtime?.id === 'Disabled' || props.states?.runtime?.id === 'Disabled'

  return (
    <div className="mb-6 p-6 bg-gradient-to-br from-emerald-50 to-blue-50 dark:from-gray-800 dark:to-gray-700 rounded-lg border border-(--portal-standard-success-text)/30 shadow-sm">
      <h4 className="text-xl font-semibold text-(--portal-standard-text) mb-4 flex items-center gap-2">
        <span>🛡️</span>
        <span>Governance & Protection</span>
      </h4>
      {typeof envId === 'string' && envId && (
        <Link className="portal-btn portal-btn-secondary mb-4" prefetch={false}
          href={{ pathname: '/power-platform/inventory-reports', query: {
            report: 'environment-group-membership', asset: envId,
          } }}>
          Review this environment&apos;s group inventory
        </Link>
      )}
      <RemoveAcpDialog
        open={removeAcpOpen}
        onOpenChange={setRemoveAcpOpen}
        target={envId ? { kind: 'environment', environmentId: envId } : null}
        targetLabel={envName}
        onRemoved={() => setRuleAssignmentsRefresh((count) => count + 1)}
      />

      {/* Environment State Controls */}
      <div className="mb-6 p-4 bg-(--portal-standard-panel) rounded-lg border-2 border-(--portal-standard-info-text)/30">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
              {isDisabled ? (
                <>
                  <span className="text-(--portal-standard-danger-text) text-lg">⏸</span>
                  <span>Environment Disabled</span>
                </>
              ) : (
                <>
                  <span className="text-(--portal-standard-success-text) text-lg">▶</span>
                  <span>Environment Active</span>
                </>
              )}
            </div>
            <div className="text-xs text-(--portal-standard-muted) space-y-1 mb-3">
              {isDisabled ? (
                <>
                  <div>⚠️ This environment is currently disabled:</div>
                  <div className="ml-3">• Users cannot access this environment</div>
                  <div className="ml-3">• Apps and flows are stopped</div>
                  <div className="ml-3">• Data is preserved but inaccessible</div>
                  <div className="ml-3">• Can be re-enabled at any time</div>
                </>
              ) : (
                <>
                  <div>Control environment accessibility:</div>
                  <div className="ml-3">• Enable: Allow user access and operations</div>
                  <div className="ml-3">• Disable: Prevent access while preserving data</div>
                </>
              )}
            </div>
            {envStateOp.error && (
              <div className="mt-2 p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                ❌ {envStateOp.error}
              </div>
            )}
          </div>
          <div className="flex flex-col gap-2">
            {isDisabled ? (
              <button
                type="button"
                onClick={() => handleEnableEnvironment(envId, envName)}
                disabled={envStateOp.loading}
                className="px-4 py-2 text-sm font-medium text-white bg-green-600 hover:bg-green-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center gap-2 whitespace-nowrap"
              >
                {envStateOp.loading ? (
                  <>
                    <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                    <span>Enabling...</span>
                  </>
                ) : (
                  <>
                    <span>▶</span>
                    <span>Enable Environment</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleDisableEnvironment(envId, envName)}
                disabled={envStateOp.loading}
                className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center gap-2 whitespace-nowrap"
              >
                {envStateOp.loading ? (
                  <>
                    <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                    <span>Disabling...</span>
                  </>
                ) : (
                  <>
                    <span>⏸</span>
                    <span>Disable Environment</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Portal Links Section */}
      {(props.clientUris?.admin || props.clientUris?.maker || props.linkedEnvironmentMetadata?.instanceUrl) && (
        <div className="mt-6 mb-6">
          <h4 className="text-lg font-semibold text-(--portal-standard-text) mb-4">🌐 Portals & Links</h4>
          
          {(props.clientUris?.admin || props.clientUris?.maker) && (
            <div className="flex flex-wrap gap-2 mb-4">
              {props.clientUris?.admin && (
                <a 
                  href={props.clientUris.admin} 
                  target="_blank" 
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-gradient-to-br from-blue-50 to-blue-100 dark:from-blue-900/30 dark:to-blue-800/30 border border-(--portal-standard-info-text)/30 hover:border-(--portal-standard-info-text) transition-all duration-200 hover:shadow text-sm"
                >
                  <span>🛠️</span>
                  <span className="font-medium text-(--portal-standard-text)">Admin Portal</span>
                </a>
              )}
              {props.clientUris?.maker && (
                <a 
                  href={props.clientUris.maker} 
                  target="_blank" 
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-gradient-to-br from-green-50 to-green-100 dark:from-green-900/30 dark:to-green-800/30 border border-(--portal-standard-success-text)/30 hover:border-(--portal-standard-success-text) transition-all duration-200 hover:shadow text-sm"
                >
                  <span>🎨</span>
                  <span className="font-medium text-(--portal-standard-text)">Maker Portal</span>
                </a>
              )}
            </div>
          )}
          
          {props.linkedEnvironmentMetadata?.instanceUrl && (
            <div className="p-4 bg-(--portal-standard-surface) rounded-lg border border-(--portal-standard-border)">
              <h5 className="text-sm font-semibold text-(--portal-standard-text) mb-3">Dataverse Organization URLs</h5>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {props.linkedEnvironmentMetadata.instanceUrl && (
                  <div>
                    <div className="text-xs font-medium text-(--portal-standard-muted) mb-1">Organization URL</div>
                    <a
                      href={props.linkedEnvironmentMetadata.instanceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) text-xs break-all"
                    >
                      {props.linkedEnvironmentMetadata.instanceUrl}
                    </a>
                  </div>
                )}
                {props.linkedEnvironmentMetadata.instanceApiUrl && (
                  <div>
                    <div className="text-xs font-medium text-(--portal-standard-muted) mb-1">API URL</div>
                    <a
                      href={props.linkedEnvironmentMetadata.instanceApiUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) text-xs break-all"
                    >
                      {props.linkedEnvironmentMetadata.instanceApiUrl}
                    </a>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Rule-Based Policy Assignments */}
      <div className="mb-6 p-4 bg-(--portal-standard-panel) rounded-lg border-2 border-portal-accent-indigo-border">
        <div className="text-sm font-semibold text-(--portal-standard-text) mb-3 flex items-center gap-2">
          <span className="text-portal-accent-indigo-fg text-lg">📋</span>
          <span>Rule-Based Policy Assignments</span>
        </div>
        {ruleAssignmentsLoading ? (
          <div className="flex items-center gap-2 text-sm text-(--portal-standard-muted) py-2">
            <span className="inline-block w-4 h-4 border-2 border-portal-accent-indigo-border border-t-transparent rounded-full animate-spin"></span>
            <span>Loading rule assignments…</span>
          </div>
        ) : ruleAssignmentsError ? (
          <div className="p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
            ❌ {ruleAssignmentsError}
          </div>
        ) : ruleAssignments.length === 0 ? (
          <div className="text-xs text-(--portal-standard-muted) py-1">
            No rule-based policy assignments for this environment.
          </div>
        ) : (
          <div className="space-y-2">
            {ruleAssignments.map((assignment, idx) => {
              const policyName = assignment.policyName || assignment.name || assignment.policyId || `Policy ${idx + 1}`
              const assignmentType = assignment.assignmentType ?? assignment.behaviorType ?? ''
              const ruleSetCount = assignment.ruleSetCount ?? assignment.ruleSets?.length ?? null
              const policyId = assignment.policyId ?? assignment.id ?? ''
              return (
                <div key={policyId || idx} className="p-3 bg-portal-accent-indigo-bg rounded border border-portal-accent-indigo-border">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-(--portal-standard-text) truncate">{policyName}</div>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-(--portal-standard-muted)">
                        {assignmentType && (
                          <span><span className="font-medium">Type:</span> {assignmentType}</span>
                        )}
                        {ruleSetCount !== null && (
                          <span><span className="font-medium">Rule Sets:</span> {ruleSetCount}</span>
                        )}
                        {policyId && (
                          <span className="font-mono text-[10px] text-(--portal-standard-muted) truncate max-w-[20rem]">{policyId}</span>
                        )}
                      </div>
                    </div>
                    {assignmentType && (
                      <span className={`shrink-0 text-xs px-2 py-0.5 rounded-full font-medium ${
                        assignmentType === 'Exclude'
                          ? 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
                          : assignmentType === 'Include'
                          ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                          : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
                      }`}>
                        {assignmentType}
                      </span>
                    )}
                  </div>

                  {policyId && effectiveAcp[policyId] && (
                    <div className="mt-3 border-t border-portal-accent-indigo-border pt-3">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedAcp((current) => ({
                            ...current,
                            [policyId]: !current[policyId],
                          }))
                        }
                        className="text-xs font-medium text-portal-accent-indigo-fg hover:underline"
                      >
                        {expandedAcp[policyId] ? 'Hide' : 'Show'} advanced connector policy (
                        {effectiveAcp[policyId].connectors.length} allowed connector
                        {effectiveAcp[policyId].connectors.length === 1 ? '' : 's'})
                      </button>
                      <button
                        type="button"
                        onClick={() => setRemoveAcpOpen(true)}
                        className="ml-4 text-xs font-medium text-(--portal-standard-danger-text) hover:underline"
                      >
                        Remove advanced connector policy…
                      </button>
                      {expandedAcp[policyId] && (
                        <div className="mt-3">
                          <AcpConnectorTable
                            connectors={effectiveAcp[policyId].connectors}
                            ruleSetVersion={effectiveAcp[policyId].version}
                          />
                          <a
                            href="/power-platform/governance/advanced-connector-policies"
                            className="mt-2 inline-block text-xs text-portal-accent-indigo-fg hover:underline"
                          >
                            Open Advanced Connector Policies →
                          </a>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Managed Environment Controls */}
      <div className="mb-6 p-4 bg-(--portal-standard-panel) rounded-lg border-2 border-(--portal-standard-success-text)/30">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
              {isManaged ? (
                <>
                  <span className="text-(--portal-standard-success-text) text-lg">✓</span>
                  <span>Managed Environment Enabled</span>
                </>
              ) : (
                <>
                  <span className="text-(--portal-standard-muted) text-lg">○</span>
                  <span>Managed Environment Disabled</span>
                </>
              )}
            </div>
            <div className="text-xs text-(--portal-standard-muted) space-y-1 mb-3">
              <div>Managed environments provide enhanced governance controls:</div>
              <div className="ml-3">• Sharing limits for apps and flows</div>
              <div className="ml-3">• Usage insights and analytics</div>
              <div className="ml-3">• Data loss prevention policies</div>
              <div className="ml-3">• Maker welcome content</div>
            </div>
            {managedOp.error && (
              <div className="mt-2 p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                ❌ {managedOp.error}
              </div>
            )}
          </div>
          <div className="flex flex-col gap-2">
            {isManaged ? (
              <button
                type="button"
                onClick={() => handleDisableManagedEnvironment(envId, envName)}
                disabled={managedOp.loading}
                className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center gap-2 whitespace-nowrap"
              >
                {managedOp.loading ? (
                  <>
                    <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                    <span>Disabling...</span>
                  </>
                ) : (
                  <>
                    <span>🚫</span>
                    <span>Disable Managed</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleEnableManagedEnvironment(envId, envName)}
                disabled={managedOp.loading}
                className="w-40 px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center justify-center gap-2 whitespace-nowrap"
              >
                {managedOp.loading ? (
                  <>
                    <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                    <span>Enabling...</span>
                  </>
                ) : (
                  <>
                    <span>✓</span>
                    <span>Enable Managed</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Environment Backup Controls */}
      <div className="mb-6 p-4 bg-(--portal-standard-panel) rounded-lg border-2 border-(--portal-standard-info-text)/30">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
              <span className="text-(--portal-standard-info-text) text-lg">💾</span>
              <span>Environment Backup</span>
            </div>
            <div className="text-xs text-(--portal-standard-muted) space-y-1 mb-3">
              <div>Create an on-demand backup of this environment:</div>
              <div className="ml-3">• Full environment backup including data</div>
              <div className="ml-3">• Optional custom label for identification</div>
              <div className="ml-3">• Backups managed according to retention policy</div>
            </div>
            <input
              type="text"
              id={`backup-label-${envId}`}
              aria-label="Backup label"
              placeholder="Backup label (optional)"
              className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-lg bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) dark:focus:ring-blue-400 focus:border-transparent"
            />
            {backupOps[envId]?.loading && (
              <div className="mt-2 p-2 bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/30 rounded text-xs text-(--portal-standard-info-text) flex items-center gap-2">
                <span className="inline-block w-4 h-4 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin"></span>
                <span>Creating backup...</span>
              </div>
            )}
            {backupOps[envId]?.success && (
              <div className="mt-2 p-2 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded text-xs text-(--portal-standard-success-text)">
                ✅ {backupOps[envId].success}
              </div>
            )}
            {backupOps[envId]?.error && (
              <div className="mt-2 p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                ❌ {backupOps[envId].error}
              </div>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => {
                const label = (document.getElementById(`backup-label-${envId}`) as HTMLInputElement)?.value || undefined;
                handleCreateBackup(envId, envName, label);
              }}
              disabled={backupOps[envId]?.loading}
              className="w-40 px-4 py-2 text-sm font-medium text-white bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {backupOps[envId]?.loading ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                  <span>Creating...</span>
                </>
              ) : (
                <>
                  <span>💾</span>
                  <span>Create Backup</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                if (showBackups[envId]) {
                  setShowBackups(prev => ({ ...prev, [envId]: false }));
                } else {
                  handleGetBackups(envId, envName);
                }
              }}
              disabled={backupsList[envId]?.loading}
              className="w-40 px-4 py-2 text-sm font-medium text-white bg-portal-accent-cyan-solid hover:bg-portal-accent-cyan-solid-hover disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {backupsList[envId]?.loading ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                  <span>Loading...</span>
                </>
              ) : (
                <>
                  <span>📋</span>
                  <span>{showBackups[envId] ? 'Hide Backups' : 'View Backups'}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Backups List Display */}
        {showBackups[envId] && (
          <div className="mt-4 pt-4 border-t border-(--portal-standard-info-text)/30">
            {backupsList[envId]?.loading ? (
              <div className="p-3 bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/30 rounded text-sm text-(--portal-standard-info-text) flex items-center justify-center gap-2">
                <span className="inline-block w-4 h-4 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin"></span>
                <span>Loading backups...</span>
              </div>
            ) : backupsList[envId]?.error ? (
              <div className="p-3 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-sm text-(--portal-standard-danger-text)">
                ❌ {backupsList[envId].error}
              </div>
            ) : (backupsList[envId]?.backups?.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <div className="text-sm font-semibold text-(--portal-standard-text) mb-3">
                  Available Backups ({backupsList[envId]?.backups?.length ?? 0})
                </div>
                {backupsList[envId]?.backups?.map((backup, idx) => (
                  <div key={backup.id || idx} className="p-3 bg-(--portal-standard-surface) rounded border border-(--portal-standard-border)">
                    <div className="flex justify-between items-start gap-3">
                      <div className="flex-1 space-y-2">
                        {backup.label && (
                          <div className="text-sm font-medium text-(--portal-standard-text)">
                            🏷️ {backup.label}
                          </div>
                        )}
                        <div className="text-xs text-(--portal-standard-muted) space-y-0.5">
                          {backup.backupPointDateTime && (
                            <div>
                              <span className="font-medium">Backup Point:</span> {formatAbsoluteDateTime(backup.backupPointDateTime)}
                            </div>
                          )}
                          {backup.backupExpiryDateTime && (
                            <div>
                              <span className="font-medium">Expires:</span> {formatAbsoluteDateTime(backup.backupExpiryDateTime)}
                            </div>
                          )}
                          {backup.createdBy?.displayName && (
                            <div>
                              <span className="font-medium">Created By:</span> {backup.createdBy.displayName}
                            </div>
                          )}
                          {backup.id && (
                            <div className="font-mono text-[10px] text-(--portal-standard-muted)">
                              <span className="font-medium">ID:</span> {backup.id}
                            </div>
                          )}
                        </div>
                      </div>
                      {backup.backupExpiryDateTime && new Date(backup.backupExpiryDateTime) > new Date() && (
                        <span className="text-xs px-2 py-1 bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) rounded">
                          Active
                        </span>
                      )}
                    </div>
                  </div>
                )) ?? []}
              </div>
            ) : (
              <div className="p-3 bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded text-sm text-(--portal-standard-muted) text-center">
                No backups found for this environment
              </div>
            )}
          </div>
        )}
      </div>

      {/* Force Failover Controls */}
      <div className="mb-6 p-4 bg-(--portal-standard-panel) rounded-lg border-2 border-(--portal-standard-danger-text)/30">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
              <span className="text-(--portal-standard-danger-text) text-lg">⚠️</span>
              <span>Force Failover</span>
            </div>
            <div className="text-xs text-(--portal-standard-muted) space-y-1 mb-3">
              <div className="font-semibold text-(--portal-standard-danger-text)">⚠️ Disaster Recovery Only</div>
              <div>Force failover to secondary geo-redundant region:</div>
              <div className="ml-3">• Triggers failover to secondary region</div>
              <div className="ml-3">• Disruptive operation - environment temporarily unavailable</div>
              <div className="ml-3">• In-progress transactions may be lost</div>
              <div className="ml-3">• Use only in disaster recovery scenarios</div>
            </div>
            {failoverOps[envId]?.loading && (
              <div className="mt-2 p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text) flex items-center gap-2">
                <span className="inline-block w-4 h-4 border-2 border-(--portal-standard-danger-text) border-t-transparent rounded-full animate-spin"></span>
                <span>Initiating force failover...</span>
              </div>
            )}
            {failoverOps[envId]?.success && (
              <div className="mt-2 p-2 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded text-xs text-(--portal-standard-success-text)">
                ✅ {failoverOps[envId].success}
              </div>
            )}
            {failoverOps[envId]?.error && (
              <div className="mt-2 p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                ❌ {failoverOps[envId].error}
              </div>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => handleForceFailover(envId, envName)}
              disabled={failoverOps[envId]?.loading}
              className="w-40 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {failoverOps[envId]?.loading ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                  <span>Failing Over...</span>
                </>
              ) : (
                <>
                  <span>⚠️</span>
                  <span>Force Failover</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
      
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {props.governanceConfiguration?.protectionLevel === 'Standard' && (
          <div className="p-4 bg-(--portal-standard-panel) rounded-lg border border-(--portal-standard-success-text)/30">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
              <span className="text-(--portal-standard-success-text)">✓</span>
              <span>Managed Environment</span>
            </div>
            <div className="text-sm text-(--portal-standard-success-text) font-medium mb-2">
              Protection Level: Standard
            </div>
            <div className="text-xs text-(--portal-standard-muted) space-y-1">
              <div>• Sharing limits</div>
              <div>• Usage insights</div>
              <div>• Data policies</div>
              <div>• Maker welcome content</div>
            </div>
          </div>
        )}
        {props.protectionStatus?.keyManagedBy && (
          <div className="p-4 bg-(--portal-standard-panel) rounded-lg border border-portal-accent-purple-border">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2">🔐 Encryption</div>
            <div className="text-sm text-(--portal-standard-muted)">
              {props.protectionStatus.keyManagedBy === 'Customer' ? (
                <span className="text-portal-accent-purple-fg font-semibold">Customer-Managed Key (CMK)</span>
              ) : (
                <span>Microsoft-Managed Key</span>
              )}
            </div>
          </div>
        )}
        {props.retentionDetails?.retentionPeriod && (
          <div className="p-4 bg-(--portal-standard-panel) rounded-lg border border-(--portal-standard-info-text)/30">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2">💾 Backup Retention</div>
            <div className="text-sm text-(--portal-standard-muted) mb-2">{formatRetentionPeriod(props.retentionDetails.retentionPeriod)}</div>
            {props.retentionDetails.backupsAvailableFromDateTime && (
              <div className="text-xs text-(--portal-standard-muted)">
                Available from: {formatCalendarDate(props.retentionDetails.backupsAvailableFromDateTime)}
              </div>
            )}
          </div>
        )}
        {props.cluster?.category && (
          <div className="p-4 bg-(--portal-standard-panel) rounded-lg border border-portal-accent-cyan-border">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2">🔄 Release Cycle</div>
            <div className="text-sm text-(--portal-standard-muted) mb-2">
              {props.cluster.category === 'FirstRelease' ? (
                <span className="text-(--portal-standard-info-text) font-semibold">Early (First Release)</span>
              ) : (
                <span>Standard</span>
              )}
            </div>
            <div className="text-xs text-(--portal-standard-muted)">
              <div>Cluster: {props.cluster.number || 'N/A'}</div>
              <div>Region: {props.cluster.geoShortName || 'N/A'}</div>
            </div>
          </div>
        )}
      </div>
      
      {/* Restore Environment Controls */}
      <div className="mb-6 p-4 bg-(--portal-standard-panel) rounded-lg border-2 border-(--portal-standard-warning-text)/30">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
              <span className="text-(--portal-standard-warning-text) text-lg">⏪</span>
              <span>Restore Environment</span>
            </div>
            <div className="text-xs text-(--portal-standard-muted) space-y-1 mb-3">
              <div>Restore environment data to a previous point in time:</div>
              <div className="ml-3">• Overwrites current data with the selected backup point</div>
              <div className="ml-3">• Enter the backup point date/time (from the backups list above)</div>
              <div className="ml-3">• Operation runs asynchronously and may take several minutes</div>
            </div>
            {restoreOps[envId]?.loading && (
              <div className="mt-2 p-2 bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 rounded text-xs text-(--portal-standard-warning-text) flex items-center gap-2">
                <span className="inline-block w-4 h-4 border-2 border-(--portal-standard-warning-text) border-t-transparent rounded-full animate-spin"></span>
                <span>Initiating restore...</span>
              </div>
            )}
            {restoreOps[envId]?.success && (
              <div className="mt-2 p-2 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded text-xs text-(--portal-standard-success-text)">
                ✅ {restoreOps[envId].success}
              </div>
            )}
            {restoreOps[envId]?.error && (
              <div className="mt-2 p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                ❌ {restoreOps[envId].error}
              </div>
            )}
            <div className="mt-3">
              <label htmlFor={`restore-point-${envId}`} className="block text-xs font-medium text-(--portal-standard-muted) mb-1">
                Restore Point Date/Time (ISO 8601)
              </label>
              <input
                id={`restore-point-${envId}`}
                type="datetime-local"
                value={restoreDateTime}
                onChange={e => setRestoreDateTime(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-lg bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) focus:ring-2 focus:ring-amber-500 dark:focus:ring-amber-400 focus:border-transparent"
              />
              <div className="mt-1 text-xs text-(--portal-standard-muted)">
                Tip: Use a backup point date/time from the &quot;View Backups&quot; list above
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-2 min-w-[10rem]">
            <button
              type="button"
              onClick={async () => {
                if (!restoreDateTime) return
                const restorePoint = new Date(restoreDateTime)
                const confirmed = await confirm({
                  title: `Restore ${envName}?`,
                  description: `Environment ${envName} (${envId}) will be restored to its state at ${formatAbsoluteDateTime(restorePoint)}. Changes made after that point are lost, and the environment may be unavailable while the restore runs.`,
                  confirmText: 'Restore environment',
                  destructive: true,
                })
                if (!confirmed) return
                handleRestoreEnvironment(envId, envName, restorePoint.toISOString())
              }}
              disabled={restoreOps[envId]?.loading || !restoreDateTime}
              className="w-40 px-4 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {restoreOps[envId]?.loading ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                  <span>Restoring...</span>
                </>
              ) : (
                <>
                  <span>⏪</span>
                  <span>Restore</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Copy Environment Controls */}
      <div className="mb-6 p-4 bg-(--portal-standard-panel) rounded-lg border-2 border-portal-accent-violet-border">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <div className="text-sm font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
              <span className="text-portal-accent-violet-fg text-lg">📋</span>
              <span>Copy Environment</span>
            </div>
            <div className="text-xs text-(--portal-standard-muted) space-y-1 mb-3">
              <div>Copy this environment to an existing target environment:</div>
              <div className="ml-3">• <strong>Minimal Copy</strong> — copies customizations and schema only (no data)</div>
              <div className="ml-3">• <strong>Full Copy</strong> — copies everything including data</div>
              <div className="ml-3">• Target environment will be overwritten</div>
            </div>
            {copyOps[envId]?.loading && (
              <div className="mt-2 p-2 bg-portal-accent-violet-bg border border-portal-accent-violet-border rounded text-xs text-portal-accent-violet-fg flex items-center gap-2">
                <span className="inline-block w-4 h-4 border-2 border-portal-accent-violet-border border-t-transparent rounded-full animate-spin"></span>
                <span>Initiating copy...</span>
              </div>
            )}
            {copyOps[envId]?.success && (
              <div className="mt-2 p-2 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded text-xs text-(--portal-standard-success-text)">
                ✅ {copyOps[envId].success}
              </div>
            )}
            {copyOps[envId]?.error && (
              <div className="mt-2 p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                ❌ {copyOps[envId].error}
              </div>
            )}
            <div className="mt-3 space-y-2">
              <div>
                <label htmlFor={`copy-target-${envId}`} className="block text-xs font-medium text-(--portal-standard-muted) mb-1">
                  Target Environment ID (GUID)
                </label>
                <input
                  id={`copy-target-${envId}`}
                  type="text"
                  placeholder="e.g. 00000000-0000-0000-0000-000000000000"
                  value={copyTargetId}
                  onChange={e => setCopyTargetId(e.target.value.trim())}
                  className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-lg bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) focus:ring-2 focus:ring-[color:var(--portal-standard-focus)]  focus:border-transparent font-mono"
                />
              </div>
              <div>
                <label htmlFor={`copy-type-${envId}`} className="block text-xs font-medium text-(--portal-standard-muted) mb-1">
                  Copy Type
                </label>
                <select
                  id={`copy-type-${envId}`}
                  value={copyType}
                  onChange={e => setCopyType(e.target.value as 'MinimalCopy' | 'FullCopy')}
                  className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-lg bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) focus:ring-2 focus:ring-[color:var(--portal-standard-focus)]  focus:border-transparent"
                >
                  <option value="MinimalCopy">Minimal Copy (schema only)</option>
                  <option value="FullCopy">Full Copy (schema + data)</option>
                </select>
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-2 min-w-[10rem]">
            <button
              type="button"
              onClick={async () => {
                if (!copyTargetId) return
                const confirmed = await confirm({
                  title: 'Overwrite the target environment?',
                  description: `A ${copyType === 'FullCopy' ? 'full copy (customizations, schema, and data)' : 'minimal copy (customizations and schema only)'} of ${envName} will overwrite target environment ${copyTargetId}. Existing content in the target environment is replaced and cannot be recovered from this portal.`,
                  confirmText: 'Overwrite target',
                  destructive: true,
                })
                if (!confirmed) return
                handleCopyEnvironment(envId, envName, copyTargetId, copyType)
              }}
              disabled={copyOps[envId]?.loading || !copyTargetId}
              className="w-40 px-4 py-2 text-sm font-medium text-white bg-portal-accent-violet-solid hover:bg-portal-accent-violet-solid-hover disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {copyOps[envId]?.loading ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                  <span>Copying...</span>
                </>
              ) : (
                <>
                  <span>📋</span>
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Delete Environment Section */}
      {canDelete(session) && (
        <div className="mt-6 p-4 bg-(--portal-standard-panel) rounded-lg border-2 border-(--portal-standard-danger-text)/30">
          <div className="text-sm font-semibold text-(--portal-standard-text) mb-4 flex items-center gap-2">
            <span className="text-(--portal-standard-danger-text) text-lg">🚨</span>
            <span>Danger Zone</span>
          </div>

          {/* Reset */}
          <div className="flex items-start justify-between gap-4 mb-4 pb-4 border-b border-(--portal-standard-danger-text)/30">
            <div className="flex-1">
              <div className="text-sm font-semibold text-(--portal-standard-text) mb-1">Reset Environment</div>
              <div className="text-xs text-(--portal-standard-muted) mb-2">
                Removes all customizations, apps, flows and data — returns environment to a clean state. Cannot be undone.
              </div>
              {resetOps[envId]?.loading && (
                <div className="p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text) flex items-center gap-2">
                  <span className="inline-block w-4 h-4 border-2 border-(--portal-standard-danger-text) border-t-transparent rounded-full animate-spin"></span>
                  <span>Initiating reset...</span>
                </div>
              )}
              {resetOps[envId]?.success && (
                <div className="p-2 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded text-xs text-(--portal-standard-success-text)">
                  ✅ {resetOps[envId].success}
                </div>
              )}
              {resetOps[envId]?.error && (
                <div className="p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                  ❌ {resetOps[envId].error}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => handleResetEnvironment(envId, envName)}
              disabled={resetOps[envId]?.loading}
              className="px-4 py-2 text-sm font-medium text-white bg-orange-600 hover:bg-orange-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center gap-2 whitespace-nowrap"
            >
              {resetOps[envId]?.loading ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                  <span>Resetting...</span>
                </>
              ) : (
                <>
                  <span>🔄</span>
                  <span>Reset</span>
                </>
              )}
            </button>
          </div>

          {/* Delete */}
          {!(props?.isDefault || environment?.properties?.isDefault) && (
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1">
              <div className="text-sm font-semibold text-(--portal-standard-text) mb-1">Delete Environment</div>
              <div className="text-xs text-(--portal-standard-muted) mb-2">
                Permanently deletes this environment and all its apps, flows, data and configurations. Cannot be undone.
              </div>
              {deleteEnvOps[envId]?.error && (
                <div className="p-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-xs text-(--portal-standard-danger-text)">
                  ❌ {deleteEnvOps[envId].error}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => handleDeleteEnvironment(envId, envName)}
              disabled={deleteEnvOps[envId]?.loading}
              className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors duration-200 flex items-center gap-2 whitespace-nowrap"
            >
              {deleteEnvOps[envId]?.loading ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                  <span>Deleting...</span>
                </>
              ) : (
                <>
                  <span>🗑️</span>
                  <span>Delete</span>
                </>
              )}
            </button>
          </div>
          )}
        </div>
      )}
    </div>
  )
}
