'use client'

import { useMemo, useState } from 'react'
import { MagnifyingGlassIcon, PuzzlePieceIcon } from '@heroicons/react/24/outline'
import { useApiData } from '@/lib/apiClient'

export interface ConnectorGroupLike {
  classification?: string
  connectors?: { id?: string; name?: string; type?: string }[]
}

interface CatalogConnector {
  id?: string
  name?: string
  displayName?: string
  iconUri?: string
  publisher?: string
  tier?: string
}

interface CatalogResponse {
  value?: CatalogConnector[]
}

const COLUMNS = [
  {
    key: 'confidential',
    label: 'Business',
    badge: 'portal-badge-canvas',
  },
  {
    key: 'general',
    label: 'Non-Business',
    badge: 'portal-badge-neutral',
  },
  {
    key: 'blocked',
    label: 'Blocked',
    badge: 'portal-badge-danger',
  },
] as const

/** Normalize a connector reference so catalog lookups match DLP group entries.
 *  DLP returns ids like `/providers/Microsoft.PowerApps/apis/shared_sharepointonline`;
 *  the catalog exposes both that id and the bare `shared_sharepointonline` name. */
function connectorKey(value?: string): string {
  if (!value) return ''
  const trimmed = value.trim().toLowerCase()
  return trimmed.split('/').filter(Boolean).pop() ?? trimmed
}

function connectorAliases(value?: string): string[] {
  const key = connectorKey(value)
  if (!key) return []
  const unsharedKey = key.replace(/^shared_/, '')
  return unsharedKey === key ? [key] : [key, unsharedKey]
}

function ConnectorIcon({
  displayName,
  iconUri,
}: {
  displayName: string
  iconUri?: string
}) {
  const [errored, setErrored] = useState(false)

  if (!iconUri || errored) {
    return <PuzzlePieceIcon className="h-6 w-6 flex-shrink-0 portal-standard-muted" />
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={iconUri}
      alt=""
      aria-hidden="true"
      title={displayName}
      className="h-6 w-6 flex-shrink-0 rounded object-contain portal-card"
      onError={() => setErrored(true)}
    />
  )
}

/** Derive the Microsoft Learn connector doc URL, matching the connector catalog page. */
function getLearnDocUrl(name?: string): string | null {
  const slug = connectorKey(name).replace(/^shared_/, '')
  return slug ? `https://learn.microsoft.com/en-us/connectors/${slug}/` : null
}

/** Fallback label when the connector isn't in the catalog: `shared_sharepoint_online` → `Sharepoint Online`. */
function humanizeConnectorName(value?: string): string {
  const slug = connectorKey(value).replace(/^shared_/, '')
  if (!slug) return 'Unknown connector'
  return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())
}

/** Map the raw DLP classification to the label Power Platform admins actually see. */
export function classificationLabel(classification?: string): string {
  if (!classification) return '—'
  const match = COLUMNS.find((c) => c.key === classification.toLowerCase())
  return match?.label ?? classification
}

export default function ConnectorGroupColumns({
  groups,
  defaultClassification,
  isLoading = false,
  emptyMessage = 'No connector groups returned for this policy.',
}: {
  groups: ConnectorGroupLike[]
  defaultClassification?: string
  isLoading?: boolean
  emptyMessage?: string
}) {
  const { data: catalog } = useApiData<CatalogResponse>('/api/power-platform/connectors/catalog', {
    dedupingInterval: 600_000,
  })
  const [search, setSearch] = useState('')

  const catalogMap = useMemo(() => {
    const map = new Map<string, CatalogConnector>()
    for (const c of catalog?.value ?? []) {
      for (const alias of [...connectorAliases(c.name), ...connectorAliases(c.id)]) {
        if (!map.has(alias)) map.set(alias, c)
      }
    }
    return map
  }, [catalog?.value])

  const columns = useMemo(() => {
    const query = search.trim().toLowerCase()

    return COLUMNS.map((col) => {
      const matched = groups.filter((g) => (g.classification ?? '').toLowerCase() === col.key)
      const seen = new Set<string>()
      const connectors = matched
        .flatMap((g) => g.connectors ?? [])
        .map((c) => {
          const idKey = connectorKey(c.id)
          const nameKey = connectorKey(c.name)
          const key = idKey || nameKey
          const meta = [...connectorAliases(c.id), ...connectorAliases(c.name)]
            .map((alias) => catalogMap.get(alias))
            .find((candidate) => candidate !== undefined)
          return {
            key,
            displayName: meta?.displayName || humanizeConnectorName(c.id || c.name),
            iconUri: meta?.iconUri,
            publisher: meta?.publisher,
            tier: meta?.tier,
            rawName: meta?.name || c.name || c.id,
          }
        })
        .filter((c) => {
          if (!c.key || seen.has(c.key)) return false
          seen.add(c.key)
          return true
        })
        .sort((a, b) => a.displayName.localeCompare(b.displayName))

      const visible = query
        ? connectors.filter(
            (c) =>
              c.displayName.toLowerCase().includes(query) ||
              (c.rawName ?? '').toLowerCase().includes(query)
          )
        : connectors

      return {
        ...col,
        present: matched.length > 0,
        isDefault: (defaultClassification ?? '').toLowerCase() === col.key,
        total: connectors.length,
        visible,
      }
    })
  }, [groups, catalogMap, defaultClassification, search])

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm portal-standard-muted">
        <div className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--portal-standard-border)] border-t-[var(--portal-standard-accent)]" />
        Loading connector groups…
      </div>
    )
  }

  if (groups.length === 0) {
    return <p className="text-sm portal-standard-muted">{emptyMessage}</p>
  }

  return (
    <div className="space-y-3">
      <div className="relative max-w-xs">
        <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 portal-standard-muted" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter connectors…"
          aria-label="Filter connectors"
          className="portal-input w-full py-1.5 pl-8 pr-3 text-sm"
        />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {columns.map((col) => (
          <div key={col.key} className="portal-card flex flex-col overflow-hidden rounded-lg">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--portal-standard-border)] px-3 py-2">
              <span className={`portal-badge ${col.badge}`}>{col.label}</span>
              <span className="flex items-center gap-1.5 text-xs font-normal opacity-80">
                {col.isDefault && (
                  <span className="portal-badge portal-badge-neutral text-[10px] uppercase tracking-wide">
                    Default
                  </span>
                )}
                {col.total} connector{col.total === 1 ? '' : 's'}
              </span>
            </div>

            <div className="max-h-80 overflow-y-auto">
              {col.visible.length === 0 ? (
                <p className="px-3 py-3 text-xs portal-standard-muted">
                  {col.total === 0
                    ? col.isDefault
                      ? 'No connectors listed — all unclassified connectors default here.'
                      : col.present
                        ? 'No connectors in this group.'
                        : 'Group not defined in this policy.'
                    : 'No connectors match the filter.'}
                </p>
              ) : (
                col.visible.map((c) => {
                  const learnUrl = getLearnDocUrl(c.rawName)
                  return (
                    <div key={c.key} className="flex items-center gap-2.5 border-t border-[var(--portal-standard-border)] px-3 py-2 first:border-t-0">
                      <ConnectorIcon
                        key={c.iconUri ?? 'missing'}
                        displayName={c.displayName}
                        iconUri={c.iconUri}
                      />
                      <div className="min-w-0 flex-1">
                        {learnUrl ? (
                          <a
                            href={learnUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block truncate text-sm font-medium hover:underline"
                            title={c.displayName}
                          >
                            {c.displayName}
                          </a>
                        ) : (
                          <p
                            className="truncate text-sm font-medium"
                            title={c.displayName}
                          >
                            {c.displayName}
                          </p>
                        )}
                        {c.publisher && (
                          <p className="truncate text-[11px] portal-standard-muted">{c.publisher}</p>
                        )}
                      </div>
                      {c.tier?.toLowerCase() === 'premium' && (
                        <span className="portal-badge portal-badge-model flex-shrink-0 text-[10px]">
                          Premium
                        </span>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
