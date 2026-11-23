'use client'

import { useState } from 'react'

export interface ConnectorBadgeInfo {
  id: string
  displayName: string
  iconUri?: string
  tier?: string
}

interface ConnectorBadgeStripProps {
  connectors: ConnectorBadgeInfo[]
  maxVisible?: number
  compact?: boolean
}

function normalizeConnectorSlug(value: unknown): string | null {
  if (!value) return null
  const raw = String(value).trim()
  if (!raw) return null
  const lastSegment = raw.split('?')[0]?.split('/').filter(Boolean).pop() ?? raw
  return lastSegment.toLowerCase()
}

export function connectorDisplayNameFromSlug(value: unknown): string {
  const slug = normalizeConnectorSlug(value)
  if (!slug) return 'Connector'
  return slug
    .replace(/^shared_/, '')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

export function connectorIconUriFromId(value: unknown, explicitIconUri?: string | null): string | undefined {
  if (explicitIconUri) return explicitIconUri
  const slug = normalizeConnectorSlug(value)
  if (!slug) return undefined
  return `https://connectoricons-prod.azureedge.net/${slug}/icon.png`
}

function ConnectorIconBadge({ connector, compact }: { connector: ConnectorBadgeInfo; compact: boolean }) {
  const [errored, setErrored] = useState(false)
  const label = connector.displayName || connectorDisplayNameFromSlug(connector.id)
  const letter = label.charAt(0).toUpperCase() || '?'

  if (!connector.iconUri || errored) {
    return (
      <span
        title={label}
        className={`inline-flex items-center justify-center rounded bg-(--portal-standard-border)/50 text-(--portal-standard-muted) font-bold shrink-0 ${compact ? 'h-5 w-5 text-[9px]' : 'h-6 w-6 text-[10px]'}`}
      >
        {letter}
      </span>
    )
  }

  return (
    <img
      src={connector.iconUri}
      alt=""
      title={label}
      className={`rounded shrink-0 object-contain bg-white/80 dark:bg-(--portal-standard-panel)/40 border border-(--portal-standard-border)/80 ${compact ? 'h-5 w-5' : 'h-6 w-6'}`}
      onError={() => setErrored(true)}
    />
  )
}

export function ConnectorBadgeStrip({ connectors, maxVisible = 8, compact = false }: ConnectorBadgeStripProps) {
  if (!connectors.length) return null

  const visibleConnectors = connectors.slice(0, maxVisible)
  const overflowCount = connectors.length - visibleConnectors.length

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {visibleConnectors.map((connector) => (
        <ConnectorIconBadge key={connector.id} connector={connector} compact={compact} />
      ))}
      {overflowCount > 0 && (
        <span className="text-[10px] text-(--portal-standard-muted)">+{overflowCount}</span>
      )}
    </div>
  )
}

export function connectorRecordToBadges(connectionReferences: Record<string, any> | undefined | null): ConnectorBadgeInfo[] {
  if (!connectionReferences) return []
  const seen = new Set<string>()
  const badges: ConnectorBadgeInfo[] = []

  for (const [key, value] of Object.entries(connectionReferences)) {
    const connectorId = value?.id ?? value?.connectorId ?? value?.apiId ?? value?.api?.name ?? key
    const dedupeKey = normalizeConnectorSlug(connectorId) ?? key.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    badges.push({
      id: dedupeKey,
      displayName: value?.displayName ?? value?.api?.displayName ?? connectorDisplayNameFromSlug(connectorId),
      iconUri: connectorIconUriFromId(connectorId, value?.iconUri ?? value?.iconUrl ?? value?.properties?.iconUri ?? value?.properties?.iconUrl),
      tier: value?.apiTier ?? value?.tier ?? value?.connectionType,
    })
  }

  return badges
}

function addConnectorCandidate(candidates: Map<string, ConnectorBadgeInfo>, connectorId: unknown, displayName?: unknown, iconUri?: unknown, tier?: unknown) {
  const slug = normalizeConnectorSlug(connectorId)
  if (!slug || candidates.has(slug)) return
  candidates.set(slug, {
    id: slug,
    displayName: typeof displayName === 'string' && displayName.trim() ? displayName : connectorDisplayNameFromSlug(slug),
    iconUri: connectorIconUriFromId(slug, typeof iconUri === 'string' ? iconUri : undefined),
    tier: typeof tier === 'string' ? tier : undefined,
  })
}

export function connectorCatalogToMap(connectors: unknown[] | undefined | null): Map<string, ConnectorBadgeInfo> {
  const map = new Map<string, ConnectorBadgeInfo>()
  for (const connector of connectors ?? []) {
    const item = connector as any
    const connectorId = item?.name ?? item?.id ?? item?.properties?.name ?? item?.properties?.connectorId
    const displayName = item?.properties?.displayName ?? item?.displayName
    const iconUri = item?.properties?.iconUri ?? item?.properties?.iconUrl ?? item?.iconUri ?? item?.iconUrl
    const tier = item?.properties?.tier ?? item?.properties?.connectionType ?? item?.tier
    addConnectorCandidate(map, connectorId, displayName, iconUri, tier)
  }
  return map
}

function walkConnectorReferences(value: unknown, add: (connectorId: unknown, displayName?: unknown) => void) {
  if (!value || typeof value !== 'object') return
  const record = value as any

  if (record.api?.name) add(record.api.name, record.api.displayName)
  if (record.apiId) add(record.apiId, record.displayName)
  if (record.connectorId) add(record.connectorId, record.displayName)
  if (record.connectionReferenceLogicalName) add(record.connectionReferenceLogicalName, record.displayName)
  if (record.connection?.connectionReferenceLogicalName) add(record.connection.connectionReferenceLogicalName, record.displayName)

  const refs = record.connectionReferences ?? record.properties?.connectionReferences ?? record.definition?.properties?.connectionReferences
  if (refs && typeof refs === 'object') {
    for (const [key, ref] of Object.entries(refs as Record<string, any>)) {
      add(ref?.api?.name ?? ref?.apiId ?? ref?.connectorId ?? ref?.connectionReferenceLogicalName ?? ref?.connection?.connectionReferenceLogicalName ?? key, ref?.displayName ?? ref?.api?.displayName)
    }
  }
}

export function flowToConnectorBadges(flow: any, connectorCatalog: Map<string, ConnectorBadgeInfo>): ConnectorBadgeInfo[] {
  const candidates = new Map<string, ConnectorBadgeInfo>()
  const add = (connectorId: unknown, displayName?: unknown) => {
    const slug = normalizeConnectorSlug(connectorId)
    if (!slug || candidates.has(slug)) return
    const catalogConnector = connectorCatalog.get(slug)
    candidates.set(slug, {
      id: slug,
      displayName: catalogConnector?.displayName ?? (typeof displayName === 'string' ? displayName : connectorDisplayNameFromSlug(slug)),
      iconUri: catalogConnector?.iconUri ?? connectorIconUriFromId(slug),
      tier: catalogConnector?.tier,
    })
  }

  walkConnectorReferences(flow, add)
  walkConnectorReferences(flow?.properties, add)
  const definition = flow?.properties?.definition ?? flow?.definition
  walkConnectorReferences(definition, add)

  const scanAction = (action: any) => {
    if (!action || typeof action !== 'object') return
    const apiId = action.inputs?.host?.apiId ?? action.inputs?.host?.api?.id ?? action.inputs?.host?.api?.name
    const connectionName = action.inputs?.host?.connectionName
    add(apiId ?? connectionName, action.inputs?.host?.api?.displayName)
    walkConnectorReferences(action, add)
  }

  for (const action of Object.values(definition?.triggers ?? {})) scanAction(action)
  for (const action of Object.values(definition?.actions ?? {})) scanAction(action)

  return [...candidates.values()]
}
