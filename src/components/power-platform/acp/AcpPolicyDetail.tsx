'use client'

import { useState } from 'react'

import AcpAssignmentList from './AcpAssignmentList'
import AcpConnectorTable from './AcpConnectorTable'
import type { AcpAssignment, AcpPolicy } from './types'

interface AcpPolicyDetailProps {
  policy: AcpPolicy
  environmentNames?: Map<string, string>
  /** Hide the raw JSON toggle when the host page already provides one. */
  showRawJsonToggle?: boolean
  /** When provided, assignments can be removed inline. */
  onRemoveAssignment?: (assignment: AcpAssignment) => Promise<void>
  /** When provided, environment and group assignments can have their ACP rule set removed. */
  onRemoveAcp?: (assignment: AcpAssignment) => void
}

function Field({ label, value, mono = false }: { label: string; value?: string; mono?: boolean }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400">{label}</p>
      <p
        className={`${mono ? 'font-mono text-xs' : 'font-medium text-sm'} break-all text-gray-900 dark:text-gray-100`}
      >
        {value || '—'}
      </p>
    </div>
  )
}

/**
 * Full detail view for a single rule-based policy, with the `ConnectorManagement`
 * rule set (the ACP allowlist) rendered as a first-class table rather than raw JSON.
 */
export default function AcpPolicyDetail({
  policy,
  environmentNames,
  showRawJsonToggle = true,
  onRemoveAssignment,
  onRemoveAcp,
}: AcpPolicyDetailProps) {
  const [showRawJson, setShowRawJson] = useState(false)
  const connectorManagement = policy.connectorManagement
  const additionalInputEntries = Object.entries(connectorManagement?.additionalInputs ?? {})

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Field label="Name" value={policy.name} />
        <Field label="Policy ID" value={policy.id} mono />
        <Field label="Tenant" value={policy.tenantId} mono />
        <Field
          label="Last modified"
          value={policy.lastModified ? new Date(policy.lastModified).toLocaleString() : undefined}
        />
      </div>

      {policy.detailError && (
        <p className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded px-3 py-2">
          Policy detail could not be fully loaded: {policy.detailError}
        </p>
      )}

      <section>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-2">
          Where this policy applies
        </h3>
        <AcpAssignmentList
          assignments={policy.assignments}
          environmentNames={environmentNames}
          onRemove={onRemoveAssignment}
          onRemoveAcp={policy.connectorManagement ? onRemoveAcp : undefined}
        />
      </section>

      <section>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-2">
          Allowed connector list
        </h3>
        {connectorManagement ? (
          <AcpConnectorTable
            connectors={connectorManagement.allowedConnectors}
            ruleSetVersion={connectorManagement.version}
          />
        ) : (
          <p className="text-sm text-gray-600 dark:text-gray-400 border border-gray-200 dark:border-gray-700 rounded px-3 py-2">
            This policy has no <code className="font-mono text-xs">ConnectorManagement</code> rule
            set, so it does not enforce an advanced connector policy.
          </p>
        )}
      </section>

      {additionalInputEntries.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-2">
            Other ConnectorManagement inputs
          </h3>
          <div className="space-y-2">
            {additionalInputEntries.map(([key, value]) => (
              <div
                key={key}
                className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs p-2 rounded bg-gray-50 dark:bg-gray-800/60"
              >
                <div className="font-medium text-gray-700 dark:text-gray-300">{key}</div>
                <pre className="md:col-span-2 whitespace-pre-wrap break-all text-gray-800 dark:text-gray-100">
                  {JSON.stringify(value, null, 2)}
                </pre>
              </div>
            ))}
          </div>
        </section>
      )}

      {policy.otherRuleSets.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-2">
            Other rule sets in this policy
          </h3>
          <div className="flex flex-wrap gap-2">
            {policy.otherRuleSets.map((ruleSet, index) => (
              <span
                key={`${ruleSet.id ?? 'rule-set'}-${index}`}
                className="px-2.5 py-1 rounded-full bg-gray-100 dark:bg-gray-800 text-xs font-medium text-gray-700 dark:text-gray-300"
              >
                {ruleSet.id ?? 'Unnamed rule set'}
                {ruleSet.version ? ` • v${ruleSet.version}` : ''}
              </span>
            ))}
          </div>
        </section>
      )}

      {showRawJsonToggle && (
        <section>
          <button
            type="button"
            onClick={() => setShowRawJson((current) => !current)}
            className="px-3 py-1.5 text-xs rounded border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700"
          >
            {showRawJson ? 'Hide raw policy JSON' : 'Show raw policy JSON'}
          </button>
          {showRawJson && (
            <pre className="mt-2 p-3 text-xs overflow-auto max-h-[28rem] bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-md text-gray-800 dark:text-gray-200">
              {JSON.stringify(policy, null, 2)}
            </pre>
          )}
        </section>
      )}
    </div>
  )
}
