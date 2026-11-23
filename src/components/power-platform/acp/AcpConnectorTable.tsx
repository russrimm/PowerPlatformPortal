'use client'

import { useMemo, useState } from 'react'
import {
  ArrowTopRightOnSquareIcon,
  MagnifyingGlassIcon,
  PuzzlePieceIcon,
} from '@heroicons/react/24/outline'

import { useConnectorCatalog } from './useConnectorCatalog'
import {
  getConnectorLearnUrl,
  isRestrictedMode,
  type AllowedConnectorEntry,
} from './types'

interface AcpConnectorTableProps {
  connectors: AllowedConnectorEntry[]
  /** Version of the `ConnectorManagement` rule set that produced this list. */
  ruleSetVersion?: string
  /** Hide the search box for compact/embedded renderings. */
  compact?: boolean
}

function ModeBadge({ mode, label }: { mode: string; label: string }) {
  const restricted = isRestrictedMode(mode)
  return (
    <span
      title={`${label}: ${mode}`}
      className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${
        restricted
          ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-200 dark:border-amber-700'
          : 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300 border border-green-200 dark:border-green-700'
      }`}
    >
      {restricted ? 'Some allowed' : 'All allowed'}
    </span>
  )
}

function ValueChips({ values, emptyLabel }: { values: string[]; emptyLabel: string }) {
  const [expanded, setExpanded] = useState(false)
  if (values.length === 0) {
    return <span className="text-xs text-gray-400 dark:text-gray-500">{emptyLabel}</span>
  }

  const visible = expanded ? values : values.slice(0, 6)
  return (
    <div className="flex flex-wrap gap-1">
      {visible.map((value) => (
        <span
          key={value}
          className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-[11px] font-mono text-gray-700 dark:text-gray-300"
        >
          {value}
        </span>
      ))}
      {values.length > 6 && (
        <button
          type="button"
          onClick={() => setExpanded((current) => !current)}
          className="px-1.5 py-0.5 rounded text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
        >
          {expanded ? 'Show less' : `+${values.length - 6} more`}
        </button>
      )}
    </div>
  )
}

/**
 * Renders an ACP `AllowedConnectorList` — one row per allowed connector with its
 * action mode, explicitly allowed actions, and connection type restrictions.
 *
 * ACP is default-deny: any connector missing from this list is blocked.
 */
export default function AcpConnectorTable({
  connectors,
  ruleSetVersion,
  compact = false,
}: AcpConnectorTableProps) {
  const { lookup } = useConnectorCatalog()
  const [search, setSearch] = useState('')

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return connectors
    return connectors.filter((connector) => {
      const meta = lookup(connector.connectorId)
      return (
        connector.connectorName.toLowerCase().includes(query) ||
        connector.connectorId.toLowerCase().includes(query) ||
        (meta?.displayName ?? '').toLowerCase().includes(query) ||
        connector.allowedActions.some((action) => action.toLowerCase().includes(query))
      )
    })
  }, [connectors, lookup, search])

  const restrictedCount = connectors.filter(
    (connector) =>
      isRestrictedMode(connector.actionsMode) || isRestrictedMode(connector.connectionTypesMode)
  ).length

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="px-2.5 py-1 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-xs font-medium">
          {connectors.length} connector{connectors.length === 1 ? '' : 's'} allowed
        </span>
        <span className="px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 text-xs font-medium">
          {restrictedCount} with restrictions
        </span>
        {ruleSetVersion && (
          <span className="px-2.5 py-1 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 text-xs font-medium">
            ConnectorManagement v{ruleSetVersion}
          </span>
        )}
        <span className="text-xs text-gray-500 dark:text-gray-400">
          Connectors not listed here are blocked by default.
        </span>

        {!compact && connectors.length > 8 && (
          <div className="relative ml-auto min-w-[220px]">
            <MagnifyingGlassIcon className="absolute left-3 top-2 h-4 w-4 text-gray-400 pointer-events-none" />
            <input
              aria-label="Filter connectors or actions"
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Filter connectors or actions…"
              className="pl-9 pr-3 py-1.5 w-full text-xs border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
        <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700 text-sm"
          aria-label="Advanced connector policy connectors"
        >
          <thead className="bg-gray-50 dark:bg-gray-800">
            <tr>
              <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                Connector
              </th>
              <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                Actions
              </th>
              <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                Allowed actions
              </th>
              <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                Connection types
              </th>
              <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                Docs
              </th>
            </tr>
          </thead>
          <tbody className="bg-white dark:bg-gray-900 divide-y divide-gray-200 dark:divide-gray-700">
            {filtered.map((connector) => {
              const meta = lookup(connector.connectorId)
              const learnUrl = getConnectorLearnUrl(connector.connectorName)
              return (
                <tr
                  key={connector.connectorId}
                  className="hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors align-top"
                >
                  <td className="px-4 py-3">
                    <div className="flex items-start gap-3">
                      {meta?.iconUri ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={meta.iconUri}
                          alt=""
                          aria-hidden="true"
                          className="h-7 w-7 rounded object-contain flex-shrink-0 bg-white border border-gray-100 dark:border-gray-700"
                        />
                      ) : (
                        <PuzzlePieceIcon className="h-7 w-7 flex-shrink-0 text-gray-300 dark:text-gray-600" />
                      )}
                      <div className="min-w-0">
                        <p className="font-medium text-gray-900 dark:text-gray-100">
                          {meta?.displayName ?? connector.connectorName}
                        </p>
                        <p
                          className="text-[11px] font-mono text-gray-400 dark:text-gray-500 truncate max-w-xs"
                          title={connector.connectorId}
                        >
                          {connector.connectorName}
                        </p>
                        {(meta?.publisher || meta?.tier) && (
                          <p className="text-[11px] text-gray-400 dark:text-gray-500">
                            {[meta?.publisher, meta?.tier].filter(Boolean).join(' • ')}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>

                  <td className="px-4 py-3">
                    <ModeBadge mode={connector.actionsMode} label="AllowedActionsMode" />
                  </td>

                  <td className="px-4 py-3 max-w-sm">
                    {isRestrictedMode(connector.actionsMode) ? (
                      <ValueChips
                        values={connector.allowedActions}
                        emptyLabel="Restricted, but no actions listed"
                      />
                    ) : (
                      <span className="text-xs text-gray-500 dark:text-gray-400">
                        Every action on this connector
                      </span>
                    )}
                  </td>

                  <td className="px-4 py-3 max-w-xs">
                    <div className="space-y-1.5">
                      <ModeBadge
                        mode={connector.connectionTypesMode}
                        label="AllowedConnectionTypesMode"
                      />
                      {isRestrictedMode(connector.connectionTypesMode) && (
                        <ValueChips
                          values={connector.allowedConnectionTypes}
                          emptyLabel="Restricted, but no types listed"
                        />
                      )}
                    </div>
                  </td>

                  <td className="px-4 py-3 whitespace-nowrap">
                    {learnUrl ? (
                      <a
                        href={learnUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        Learn
                        <ArrowTopRightOnSquareIcon className="h-3 w-3" />
                      </a>
                    ) : (
                      <span className="text-xs text-gray-300 dark:text-gray-600">—</span>
                    )}
                  </td>
                </tr>
              )
            })}

            {filtered.length === 0 && (
              <tr>
                <td
                  colSpan={5}
                  className="px-4 py-10 text-center text-sm text-gray-400 dark:text-gray-500"
                >
                  {connectors.length === 0
                    ? 'This policy allows no connectors — every connector is blocked.'
                    : 'No connectors match the current filter.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
