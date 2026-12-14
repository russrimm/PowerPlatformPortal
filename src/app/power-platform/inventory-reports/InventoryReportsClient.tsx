'use client'

import { ArrowPathIcon, ArrowRightCircleIcon, ChartBarIcon, ChevronDownIcon, InboxIcon } from '@heroicons/react/24/outline'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react'

import { useConnectorCatalog } from '@/components/power-platform/acp/useConnectorCatalog'
import PageHeader from '@/app/components/PageHeader'
import { useConfirm } from '@/components/ui/use-confirm'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { useApiData } from '@/lib/apiClient'
import { INVENTORY_REPORT_PRESETS, getInventoryReportPreset } from '@/lib/power-platform/inventoryReportCatalog'
import { CONSOLIDATED_INVENTORY_REPORTS, resolveConsolidatedReport, type ConsolidatedFilters } from '@/lib/power-platform/inventoryConsolidated'
import type { RelationshipFilters } from '@/lib/power-platform/inventoryRelationships'
import type { InventoryReportFilters } from '@/lib/power-platform/inventoryReportContracts'
import { inventoryAppName, isAppInventoryReport } from '@/lib/power-platform/inventoryApp'
import { PowerAppKindBadge } from '@/components/power-platform/PowerAppKindBadge'
import { describePowerAppType, type PowerAppKind } from '@/lib/power-platform/powerAppKinds'

import { connectorDisplayNameFromSlug } from '../environments/utils/connectorBadges'
import { AppInventoryLinks, AppTypeFilter, reportRowClassification, reportRowKind } from './components/AppTypeFilter'
import InventoryAppDetails from './components/InventoryAppDetails'
import InventoryReportSurface from './components/InventoryReportSurface'
import InventoryResultsTable from './components/InventoryResultsTable'
import { inventoryReportHref, inventoryReportSearch, inventoryReportView } from './inventoryReportView'
import { INITIAL_INVENTORY_TABLE_VIEW, inventoryCellText } from './inventoryTableView'

const InventoryRelationshipsReport = dynamic(() => import('./components/InventoryRelationshipsReport'), {
  loading: () => <p role="status">Loading relationship report...</p>,
})
const InventoryPresetReport = dynamic(() => import('./components/InventoryPresetReport'), {
  loading: () => <p role="status">Loading inventory report...</p>,
})
const InventoryConsolidatedReport = dynamic(() => import('./components/InventoryConsolidatedReport'), {
  loading: () => <p role="status">Loading consolidated report...</p>,
})
const RELATIONSHIP_REPORT_ID = 'environment-group-relationships'
const RELATIONSHIP_SCENARIOS: Partial<Record<string, RelationshipFilters['scenario']>> = {
  [RELATIONSHIP_REPORT_ID]: 'all',
  'agents-direct-line-rules': 'direct-line',
  'flows-owner-connection-rules': 'owner-connections',
}

const REPORT_CATEGORIES = [
  'Counts and distribution',
  'Resource inventory',
  'Agents',
  'Connectors',
  'Environments and governance',
  'Usage and lifecycle',
] as const

type ReportCategory = (typeof REPORT_CATEGORIES)[number]

interface Report {
  id: string
  name: string
  description: string
  category: ReportCategory
  requiresConnector?: boolean
  requiresAgentId?: boolean
  supportsLastUsedDays?: boolean
  supportsCreatedWithinDays?: boolean
}

interface ReportRow {
  [key: string]: unknown
}

interface ReportData {
  count?: number
  data?: ReportRow[]
  totalRecords?: number
  resultTruncated?: boolean
  truncated?: boolean
  error?: string
  warning?: string
  skipToken?: string | null
  pageSize?: number
  hasMore?: boolean
  [key: string]: unknown
}

interface ConnectorOption {
  connectorId: string
  ResourceCount?: number
}

const REPORT_FETCH_TIMEOUT_MS = 120000

const GUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

function formatKeyLabel(key: string): string {
  const spaced = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
  if (!spaced) return key
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

function PrimitiveValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') {
    return <span className="text-(--portal-standard-muted)">—</span>
  }
  if (typeof value === 'boolean') {
    return (
      <span
        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${
          value
            ? 'border-(--portal-standard-success-text)/60 bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
            : 'border-(--portal-standard-border)/60 bg-(--portal-standard-surface) text-(--portal-standard-text)'
        }`}
      >
        {value ? 'true' : 'false'}
      </span>
    )
  }
  return <span className="break-words">{String(value)}</span>
}

interface DistributionBucketApp {
  appName?: string
  appId?: string
  environmentId?: string
}

/** Renders the "apps" column of the Connector Count Distribution report:
 *  the individual canvas app names using a given connector, so admins can see
 *  exactly which apps make up the count instead of just a number. */
function ConnectorAppUsageList({ apps }: { apps: DistributionBucketApp[] }) {
  if (!apps.length) {
    return <span className="text-(--portal-standard-muted)">—</span>
  }

  return (
    <div className="flex flex-wrap gap-2">
      {apps.map((app, idx) => (
        <span
          key={app.appId ?? idx}
          className="inline-flex max-w-[14rem] items-center truncate rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) px-2 py-1 text-sm font-medium text-(--portal-standard-text) transition-colors hover:border-(--portal-standard-focus) hover:bg-(--portal-standard-info-bg)"
          title={app.appName}
        >
          {app.appName || 'Untitled app'}
        </span>
      ))}
    </div>
  )
}

function StructuredValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined) {
    return <PrimitiveValue value={value} />
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="text-(--portal-standard-muted)">None</span>
    }

    const allPrimitive = value.every(
      (item) => item === null || ['string', 'number', 'boolean'].includes(typeof item)
    )

    if (allPrimitive) {
      return (
        <div className="flex flex-wrap gap-1">
          {value.map((item, idx) => (
            <span
              key={idx}
              className="inline-block rounded-full border border-(--portal-standard-border) bg-(--portal-standard-surface) px-2 py-0.5 text-xs text-(--portal-standard-text)"
            >
              {item === null || item === undefined || item === '' ? '—' : String(item)}
            </span>
          ))}
        </div>
      )
    }

    return (
      <div className="flex flex-col gap-2">
        {value.map((item, idx) => (
          <div
            key={idx}
            className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) p-2 transition-colors hover:border-(--portal-standard-border)"
          >
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-(--portal-standard-muted)">
              Item {idx + 1}
            </div>
            <StructuredValue value={item} depth={depth + 1} />
          </div>
        ))}
      </div>
    )
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) {
      return <span className="text-(--portal-standard-muted)">{'{ }'} empty</span>
    }
    return (
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
        {entries.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="font-medium text-(--portal-standard-muted) whitespace-nowrap">
              {formatKeyLabel(k)}:
            </dt>
            <dd className="min-w-0 text-(--portal-standard-text) break-words">
              {v !== null && typeof v === 'object' ? (
                <StructuredValue value={v} depth={depth + 1} />
              ) : (
                <PrimitiveValue value={v} />
              )}
            </dd>
          </div>
        ))}
      </dl>
    )
  }

  return <PrimitiveValue value={value} />
}

async function fetchReportJson(url: string): Promise<ReportData> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), REPORT_FETCH_TIMEOUT_MS)

  try {
    const response = await fetch(url, { signal: controller.signal })
    const text = await response.text()
    let data: ReportData = {}
    try {
      data = text ? (JSON.parse(text) as ReportData) : {}
    } catch {
      data = { error: text || 'Failed to fetch report' }
    }

    if (!response.ok) {
      const err = new Error(String(data.error || 'Failed to fetch report')) as Error & {
        status?: number
        code?: string
        details?: string
        adminRoleRequired?: boolean
      }
      err.status = response.status
      if (typeof data.code === 'string') err.code = data.code
      if (typeof data.message === 'string' && data.message !== data.error) {
        err.details = data.message
      }
      if (data.adminRoleRequired === true) err.adminRoleRequired = true
      throw err
    }

    return data
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('The report is taking longer than expected. Try again in a moment or select a smaller report.')
    }
    throw error
  } finally {
    window.clearTimeout(timeout)
  }
}

// Turn a raw result column key (camelCase / PascalCase, occasionally dotted)
// into a readable header, e.g. `sharedWithViewersUserCount` ->
// "Shared With Viewers User Count". Common acronyms stay uppercase.
const HEADER_ACRONYMS: Record<string, string> = {
  id: 'ID',
  ids: 'IDs',
  guid: 'GUID',
  url: 'URL',
  api: 'API',
  ai: 'AI',
  cli: 'CLI',
  dlp: 'DLP',
}

// Raw result keys whose auto-generated header reads awkwardly (e.g.
// "Last Modified At", "Is Quarantined"); map them to a friendlier label.
const HEADER_LABEL_OVERRIDES: Record<string, string> = {
  lastmodifiedat: 'Last Modified',
  isquarantined: 'Quarantined',
}

function formatColumnHeader(key: string): string {
  const override = HEADER_LABEL_OVERRIDES[key.toLowerCase()]
  if (override) return override

  const words = key
    .replace(/[._-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim()
    .split(/\s+/)

  return words
    .map((word) => {
      const acronym = HEADER_ACRONYMS[word.toLowerCase()]
      if (acronym) return acronym
      return word.charAt(0).toUpperCase() + word.slice(1)
    })
    .join(' ')
}

/** Report subType values mapped to admin-friendly labels. */
const SUB_TYPE_LABELS: Record<string, string> = {
  byocapp: 'Code App',
  vibeapp: 'Vibe App',
  microsoftapp: 'Managed App',
  appbuilderapp: 'App Builder App',
  powerappsapp: 'Power App',
}

function formatSubTypeValue(value: string): string {
  return SUB_TYPE_LABELS[value.toLowerCase()] || formatKeyLabel(value)
}

/** Inline toggle switch used to quarantine/unquarantine an app from the results table. */
function QuarantineToggle({
  on,
  busy,
  onChange,
  ariaLabel,
}: {
  on: boolean
  busy?: boolean
  onChange: (next: boolean) => void
  ariaLabel: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={ariaLabel}
      disabled={busy}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2       focus-visible:ring-(--portal-standard-focus) ${
              on ? 'bg-(--portal-standard-danger-text) hover:opacity-90' : 'bg-(--portal-standard-border)/50 hover:bg-(--portal-standard-border)'
      } ${busy ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
    >
      <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full shadow transition-transform ${
                on ? 'translate-x-[18px] bg-(--portal-standard-panel)' : 'translate-x-0.5 bg-white'
        }`}
      />
      {busy && (
              <span className="absolute -right-5 top-0.5 inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-(--portal-standard-focus) border-t-transparent" />
      )}
    </button>
  )
}

export interface InventoryReportsClientProps {
  requestedTenantId?: string
  initialSelectedReportId?: string
  initialPresetFilters?: InventoryReportFilters
  initialPresetFiltersError?: string
  initialConsolidatedFilters?: ConsolidatedFilters
  initialConsolidatedFiltersError?: string
  autoRun?: boolean
}

/** Result columns that carry a raw environment GUID rather than a readable name. */
const ENVIRONMENT_ID_KEYS = new Set(['environmentid', 'environmentguid', 'envid'])
/** Result columns that already carry an environment display name. */
const ENVIRONMENT_NAME_KEYS = new Set(['environmentname', 'environmentdisplayname'])

function isEnvironmentIdKey(key: string): boolean {
  return ENVIRONMENT_ID_KEYS.has(key.toLowerCase())
}

function isEnvironmentNameKey(key: string): boolean {
  return ENVIRONMENT_NAME_KEYS.has(key.toLowerCase())
}

function environmentIdFromRow(row: ReportRow): string {
  for (const [key, value] of Object.entries(row)) {
    if (!isEnvironmentIdKey(key)) continue
    const id = typeof value === 'string' ? value.trim() : ''
    if (id) return id
  }
  return ''
}

interface EnvironmentSummaryResponse {
  value?: Array<{
    name?: string
    properties?: { displayName?: string }
  }>
}

export default function InventoryReportsClient({
  initialSelectedReportId,
  autoRun,
  requestedTenantId,
  initialPresetFilters: entryPresetFilters,
  initialPresetFiltersError: entryPresetFiltersError,
  initialConsolidatedFilters: entryConsolidatedFilters,
  initialConsolidatedFiltersError: entryConsolidatedFiltersError,
}: InventoryReportsClientProps) {
  const [initialPresetFilters, setPresetFilters] = useState(entryPresetFilters)
  const [initialPresetFiltersError, setPresetFiltersError] = useState(entryPresetFiltersError)
  const [initialConsolidatedFilters, setConsolidatedFilters] = useState(entryConsolidatedFilters)
  const [initialConsolidatedFiltersError, setConsolidatedFiltersError] = useState(entryConsolidatedFiltersError)
  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [errorDetail, setErrorDetail] = useState<string | null>(null)
  const [errorAdminRequired, setErrorAdminRequired] = useState<boolean>(false)
  const [reportData, setReportData] = useState<ReportData | null>(null)
  const [inventoryFlowTableView, setInventoryFlowTableView] = useState(INITIAL_INVENTORY_TABLE_VIEW)
  const [selectedReport, setSelectedReport] = useState<string>(
    initialSelectedReportId || 'resource-landscape'
  )
  const [skipTokenStack, setSkipTokenStack] = useState<string[]>([])
  const [selectedConnectorId, setSelectedConnectorId] = useState<string>('')
  const [connectorOptions, setConnectorOptions] = useState<ConnectorOption[]>([])
  const [connectorOptionsLoading, setConnectorOptionsLoading] = useState<boolean>(false)
  const [connectorOptionsError, setConnectorOptionsError] = useState<string | null>(null)
  const [staleDays, setStaleDays] = useState<number>(7)
  const [createdWithinDays, setCreatedWithinDays] = useState<number>(30)
  const [agentIdInput, setAgentIdInput] = useState<string>('')
  const [reportDialogOpen, setReportDialogOpen] = useState<boolean>(false)
  const [isInteractive, setIsInteractive] = useState<boolean>(false)
  const [quarantineBusyId, setQuarantineBusyId] = useState<string | null>(null)
  const [appTypeFilter, setAppTypeFilter] = useState<'all' | PowerAppKind>('all')
  const [quarantineError, setQuarantineError] = useState<string | null>(null)
  const [reportSearch, setReportSearch] = useState('')
  const [reportCategory, setReportCategory] = useState('All')
  const [expandedCategories, setExpandedCategories] = useState<readonly ReportCategory[]>([])
  const categoryHeadingPrefix = useId()
  const reportRequestId = useRef(0)
  const reportTriggerRef = useRef<HTMLButtonElement>(null)
  const appTriggerRef = useRef<HTMLButtonElement>(null)
  const [appSelection, setAppSelection] = useState<{
    row: ReportRow
    report: ReportData
    tenantId?: string
  } | null>(null)
  const selectedApp = appSelection?.report === reportData && appSelection?.tenantId === requestedTenantId
    ? appSelection?.row ?? null : null

  const confirm = useConfirm()

  const handleQuarantineToggle = useCallback(
    async (row: ReportRow, nextBlocked: boolean) => {
      const appId = typeof row.appId === 'string' ? row.appId : ''
      const environmentId = typeof row.environmentId === 'string' ? row.environmentId : ''
      if (!appId || !environmentId) return

      const displayName =
        typeof row.displayName === 'string' && row.displayName ? row.displayName : appId
      const verb = nextBlocked ? 'Quarantine' : 'Unquarantine'

      const proceed = await confirm({
        title: `${verb} "${displayName}"?`,
        description: nextBlocked
          ? 'Users will not be able to run this app until it is unquarantined.'
          : 'Users will be able to run this app again.',
        destructive: nextBlocked,
        confirmText: verb,
      })
      if (!proceed) return

      setQuarantineBusyId(appId)
      setQuarantineError(null)
      try {
        const res = await fetch('/api/power-platform/apps/quarantine', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ appName: appId, environmentId, block: nextBlocked }),
        })
        const result = await res.json().catch(() => null)
        if (!res.ok) {
          setQuarantineError(result?.error || `Failed to ${verb.toLowerCase()} app (${res.status})`)
          return
        }
        setReportData((prev) => {
          if (!prev?.data) return prev
          return {
            ...prev,
            data: prev.data.map((r) => (r.appId === appId ? { ...r, isQuarantined: nextBlocked } : r)),
          }
        })
      } catch (e) {
        setQuarantineError(e instanceof Error ? e.message : `${verb} failed`)
      } finally {
        setQuarantineBusyId(null)
      }
    },
    [confirm]
  )

  const { lookup: lookupConnector } = useConnectorCatalog({
    enabled: selectedReport === 'resources-using-connector',
  })

  const connectorLabel = useCallback(
    (connectorId: string): string => {
      if (!connectorId) return ''
      const catalogDisplayName = lookupConnector(connectorId)?.displayName?.trim()
      return catalogDisplayName || connectorDisplayNameFromSlug(connectorId)
    },
    [lookupConnector]
  )

  const reports: Report[] = useMemo(
    () => [
      // ── Counts and distribution ───────────────────────────────────────────
      ...CONSOLIDATED_INVENTORY_REPORTS,

      // ── Resource inventory ────────────────────────────────────────────────
      {
        id: 'canvas-apps',
        name: 'Canvas Apps',
        description: 'List of canvas apps with basic information',
        category: 'Resource inventory',
      },
      {
        id: 'model-driven-apps',
        name: 'Model-Driven Apps',
        description: 'List of model-driven apps',
        category: 'Resource inventory',
      },
      {
        id: 'code-apps',
        name: 'Code Apps',
        description: 'Code apps and vibe apps built with the Power Apps client library (microsoft.powerapps/codeapps)',
        category: 'Resource inventory',
      },
      {
        id: 'code-apps-by-subtype',
        name: 'Code Apps by Subtype',
        description: 'Code app adoption split by subtype — byocApp (code apps) vs vibeApp (vibe apps) — per region',
        category: 'Resource inventory',
      },
      {
        id: 'app-builder-apps',
        name: 'Managed and App Builder Apps',
        description: 'Managed apps (Copilot managed runtime) and App Builder apps (microsoft.powerapps/apps), told apart by subtype',
        category: 'Resource inventory',
      },
      {
        id: 'power-apps',
        name: 'All Power Apps',
        description: 'Every Power Apps type in one list — canvas, model-driven, code, managed, App Builder, and any new type — with a labeled app type',
        category: 'Resource inventory',
      },
      {
        id: 'cloud-flows',
        name: 'Cloud Flows',
        description: 'Power Automate cloud flows',
        category: 'Resource inventory',
      },
      {
        id: 'desktop-flows',
        name: 'Desktop Flows',
        description: 'Power Automate desktop flows (Dataverse workflows category 6)',
        category: 'Resource inventory',
      },
      {
        id: 'agent-flows',
        name: 'Agent Flows',
        description: 'AI-orchestrated agent flows (microsoft.powerautomate/agentflows)',
        category: 'Resource inventory',
      },
      {
        id: 'm365-agent-flows',
        name: 'M365 Workflow Agent Flows',
        description: 'Microsoft 365 workflow agent flows (microsoft.powerautomate/m365agentflows)',
        category: 'Resource inventory',
      },
      {
        id: 'environment-resources',
        name: 'Resources by Environment',
        description: 'Resources with environment information joined',
        category: 'Resource inventory',
      },
      {
        id: 'recent-resources',
        name: 'Recently Created Resources',
        description: 'Resources created within a selectable window — from the past 24 hours up to the past year',
        category: 'Resource inventory',
        supportsCreatedWithinDays: true,
      },

      // ── Agents ────────────────────────────────────────────────────────────
      {
        id: 'copilot-agents',
        name: 'Copilot Studio Agents',
        description:
          'Full agent inventory: identity (Entra agent/app/blueprint IDs), harness, environment and environment group context, owner and creator, orchestration mode, AI model, authentication, channels, sharing counts, web search knowledge, connector capability counts, managed/quarantine state, and last used',
        category: 'Agents',
      },
      {
        id: 'agents-by-harness',
        name: 'Agents by Harness',
        description: 'Agent count split across the GitHub Copilot, Copilot Chat, and Standard authoring harnesses',
        category: 'Agents',
      },
      {
        id: 'agent-lookup',
        name: 'Find a Single Agent',
        description: 'Look up one agent by its ID and return its complete inventory record',
        category: 'Agents',
        requiresAgentId: true,
      },
      {
        id: 'agent-connector-operations',
        name: 'Agent Connector Operations',
        description:
          'Per-operation detail for Copilot Studio agents: isEnabled, usedAs, requiresEndUserConsent, whenCanBeUsed, connectionProvider, connectionIdSharedByMaker, createdBy, plus capabilitiesCounts and whether the 200-item inventory limit truncated the list',
        category: 'Agents',
      },
      {
        id: 'agents-direct-line-rules',
        name: 'Agents: Direct Line Publishing Allowed',
        description: 'PDF scenario: agents linked to environment group rules allowing Direct Line publishing. Rule metadata is in private preview, not an effective-policy assessment.',
        category: 'Agents',
      },

      // ── Connectors ────────────────────────────────────────────────────────
      {
        id: 'connector-catalog',
        name: 'Connector Catalog',
        description: 'Every connector available in the tenant with publisher, licensing tier, release stage, deprecation flag, and operation count',
        category: 'Connectors',
      },
      {
        id: 'deprecated-connectors',
        name: 'Deprecated Connectors',
        description: 'Connectors Microsoft has marked deprecated — the migration planning list',
        category: 'Connectors',
      },
      {
        id: 'top-connectors-used',
        name: 'Top connectors used',
        description: 'Top 10 connector IDs by distinct app, flow, and agent resource count',
        category: 'Connectors',
      },
      {
        id: 'connector-usage-by-environment',
        name: 'Connector Usage by Environment',
        description: 'Connector IDs used by apps, flows, and agents per environment, with the previous canvas app count retained',
        category: 'Connectors',
      },
      {
        id: 'resources-using-connector',
        name: 'Resources Using Connector',
        description: 'Select a connector ID and list every app, flow, or agent resource using it',
        category: 'Connectors',
        requiresConnector: true,
      },
      {
        id: 'flow-triggers',
        name: 'Flow Triggers',
        description: 'Which connector and operation starts each cloud, agent, and workflow agent flow, grouped by trigger',
        category: 'Connectors',
      },
      {
        id: 'http-request-trigger-flows',
        name: 'HTTP Request Trigger Flows',
        description: 'Every cloud flow started by "When an HTTP request is received" — callable endpoints to review for authentication and sharing',
        category: 'Connectors',
      },
      {
        id: 'connector-coverage',
        name: 'Connector Coverage',
        description: 'Canvas apps segmented into "has connectors" vs "no connectors"',
        category: 'Connectors',
      },
      {
        id: 'connector-count-distribution',
        name: 'Connector Count Distribution',
        description: 'Every connector used by canvas apps, with the number of apps using it and the individual app names',
        category: 'Connectors',
      },
      {
        id: 'connector-count-per-resource',
        name: 'Connector Count per Resource',
        description: 'How many apps, flows, and agents use 0, 1, 2, or more connectors — spot complexity outliers',
        category: 'Connectors',
      },
      {
        id: 'top-connectors',
        name: 'Top Canvas Apps by Connector Count',
        description: 'Canvas apps ranked by number of connectors — highest complexity first',
        category: 'Connectors',
      },
      {
        id: 'canvas-apps-with-connectors',
        name: 'Canvas Apps with Connectors',
        description: 'All canvas apps that use at least one connector, with full connector arrays',
        category: 'Connectors',
      },
      {
        id: 'connection-type-breakdown',
        name: 'Connection Type Breakdown',
        description: 'Canvas apps with connector details — review invoker vs shared connection types',
        category: 'Connectors',
      },
      {
        id: 'shared-connection-apps',
        name: 'Canvas Apps with Shared Connections',
        description: 'Apps that use shared credentials (single credential for all users) — security audit',
        category: 'Connectors',
      },

      // ── Environments and governance ───────────────────────────────────────
      {
        id: RELATIONSHIP_REPORT_ID,
        name: 'Environment Group Relationships',
        description: 'Map assets to environments, environment groups, and their separate rule records. Rule metadata is in private preview.',
        category: 'Environments and governance',
      },
      {
        id: 'flows-owner-connection-rules',
        name: 'Flows: Owner-Owned Connections Required',
        description: 'PDF scenario: flows linked to environment group rules requiring owner-owned connections. Rule metadata is in private preview, not proof of flow compliance.',
        category: 'Environments and governance',
      },
      {
        id: 'environments-by-type',
        name: 'Environments by Type',
        description: 'Environment count grouped by type (Production, Sandbox, Trial, Developer, Default, Teams) and managed state',
        category: 'Environments and governance',
      },
      {
        id: 'environment-groups-report',
        name: 'Environment Groups',
        description: 'Power Platform environment groups (microsoft.powerplatform/environmentgroups)',
        category: 'Environments and governance',
      },
      {
        id: 'environments-without-group',
        name: 'Environments Without a Group',
        description: 'Environments not assigned to an environment group, so group-level governance rules do not reach them',
        category: 'Environments and governance',
      },
      {
        id: 'quarantined-resources',
        name: 'Quarantined Apps',
        description: 'Canvas, model-driven, code, and App Builder apps currently quarantined and blocked from running',
        category: 'Environments and governance',
      },

      // ── Usage and lifecycle ───────────────────────────────────────────────
      {
        id: 'last-used-stale',
        name: 'Stale Resources (Last Used)',
        description:
          'Apps, flows, and agents with no end-user activity in the selected window — candidates for cleanup',
        category: 'Usage and lifecycle',
        supportsLastUsedDays: true,
      },
      {
        id: 'last-used-active',
        name: 'Actively Used Resources',
        description: 'Apps, flows, and agents used by end users within the selected window',
        category: 'Usage and lifecycle',
        supportsLastUsedDays: true,
      },
      {
        id: 'last-used-stale-by-type',
        name: 'Stale Resources by Type',
        description: 'Stale-resource count grouped by resource type for the selected window',
        category: 'Usage and lifecycle',
        supportsLastUsedDays: true,
      },
      {
        id: 'last-used-stale-by-environment',
        name: 'Stale Resources by Environment',
        description: 'Stale-resource count grouped by environment for the selected window',
        category: 'Usage and lifecycle',
        supportsLastUsedDays: true,
      },
      ...INVENTORY_REPORT_PRESETS,
    ],
    []
  )

  const fetchReport = async (reportId: string, skipToken: string | null = null): Promise<void> => {
    if (resolveConsolidatedReport(reportId) || RELATIONSHIP_SCENARIOS[reportId] || getInventoryReportPreset(reportId) || !reports.some(report => report.id === reportId)) return
    const requestId = ++reportRequestId.current
    setAppSelection(null)
    setLoading(true)
    setError(null)
    setErrorDetail(null)
    setErrorAdminRequired(false)
    if (!skipToken) {
      setReportData(null)
      setSkipTokenStack([])
    }

    try {
      const params = new URLSearchParams()
      if (reportId === 'm365-agent-flows' && requestedTenantId) params.set('tenant', requestedTenantId)
      if (skipToken) params.set('skipToken', skipToken)
      if (reportId === 'resources-using-connector') {
        if (!selectedConnectorId) {
          throw new Error('Select a connector before running this report')
        }
        params.set('connectorId', selectedConnectorId)
      }
      const reportInfo = reports.find((r) => r.id === reportId)
      if (reportInfo?.requiresAgentId) {
        const trimmed = agentIdInput.trim()
        if (!GUID_PATTERN.test(trimmed)) {
          throw new Error('Enter a valid agent ID (GUID) before running this report')
        }
        params.set('agentId', trimmed)
      }
      if (reportInfo?.supportsLastUsedDays) {
        params.set('days', String(staleDays))
      }
      if (reportInfo?.supportsCreatedWithinDays) {
        params.set('days', String(createdWithinDays))
      }
      const query = params.toString()
      const url = `/api/power-platform/inventory-reports/${reportId}${query ? `?${query}` : ''}`

      const data = await fetchReportJson(url)
      if (requestId !== reportRequestId.current) return
      if (data.error) {
        throw new Error(String(data.error))
      }
      setReportData(data)
    } catch (err) {
      if (requestId !== reportRequestId.current) return
      const msg = err instanceof Error ? err.message : String(err)
      console.error('Report fetch error:', err)
      setError(msg || 'An unexpected error occurred')
      const errAny = err as { details?: string; adminRoleRequired?: boolean } | null
      setErrorDetail(errAny?.details ?? null)
      setErrorAdminRequired(errAny?.adminRoleRequired === true)
    } finally {
      if (requestId === reportRequestId.current) setLoading(false)
    }
  }

  const loadConnectorOptions = async (): Promise<void> => {
    if (connectorOptions.length > 0 || connectorOptionsLoading) return

    setConnectorOptionsLoading(true)
    setConnectorOptionsError(null)
    try {
      const data = await fetchReportJson('/api/power-platform/inventory-reports/connector-options')
      const options = Array.isArray(data.data)
        ? data.data
            .map((row) => ({
              connectorId: String(row.connectorId ?? ''),
              ResourceCount: typeof row.ResourceCount === 'number' ? row.ResourceCount : Number(row.ResourceCount ?? 0),
            }))
            .filter((row) => row.connectorId)
        : []
      setConnectorOptions(options)
      if (!selectedConnectorId && options.length > 0) {
        setSelectedConnectorId(options[0].connectorId)
      }
      if (data.warning) {
        setConnectorOptionsError(data.warning)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setConnectorOptionsError(msg || 'Failed to load connector list')
    } finally {
      setConnectorOptionsLoading(false)
    }
  }

  const selectReport = (report: Report, pushHistory = true): void => {
    if (pushHistory) {
      window.history.pushState(null, '', inventoryReportHref(report.id, requestedTenantId))
      setPresetFilters(undefined)
      setPresetFiltersError(undefined)
      setConsolidatedFilters(undefined)
      setConsolidatedFiltersError(undefined)
    }
    reportRequestId.current++
    setAppSelection(null)
    setLoading(false)
    setReportDialogOpen(true)
    setSelectedReport(report.id)
    setInventoryFlowTableView(INITIAL_INVENTORY_TABLE_VIEW)
    setSkipTokenStack([])
    setReportData(null)
    setError(null)
    setErrorDetail(null)
    setErrorAdminRequired(false)

    if (resolveConsolidatedReport(report.id) || RELATIONSHIP_SCENARIOS[report.id] || getInventoryReportPreset(report.id)) return

    if (report.requiresConnector) {
      loadConnectorOptions()
      return
    }

    // Agent lookup needs an ID before it can run at all.
    if (report.requiresAgentId) {
      return
    }

    fetchReport(report.id, null)
  }

  const closeReport = () => {
    reportRequestId.current++
    setReportDialogOpen(false)
    setLoading(false)
    setAppSelection(null)
    setPresetFiltersError(undefined)
    setConsolidatedFiltersError(undefined)
  }

  const restoreHistoryView = useEffectEvent(() => {
    if (window.location.pathname !== '/power-platform/inventory-reports') return
    const params = inventoryReportSearch(new URLSearchParams(window.location.search))
    // Tenant changes must resolve through the server entry, never a shallow report change.
    if (params.tenant !== undefined && params.tenant !== requestedTenantId) return
    const view = inventoryReportView(params)
    if (initialSelectedReportId && view.reportId !== initialSelectedReportId) return
    const report = reports.find(candidate => candidate.id === view.reportId)
    if (!report) {
      closeReport()
      return
    }
    setPresetFilters(view.initialPresetFilters)
    setPresetFiltersError(view.initialPresetFiltersError)
    setConsolidatedFilters(view.initialConsolidatedFilters)
    setConsolidatedFiltersError(view.initialConsolidatedFiltersError)
    selectReport(report, false)
  })

  useEffect(() => {
    const requests = reportRequestId
    const restore = () => restoreHistoryView()
    window.addEventListener('popstate', restore)
    return () => {
      window.removeEventListener('popstate', restore)
      requests.current++
    }
  }, [])

  const handleRunReport = () => {
    setSkipTokenStack([])
    fetchReport(selectedReport, null)
  }

  const handleNextPage = () => {
    if (reportData?.skipToken) {
      setSkipTokenStack((prev) => [...prev, reportData.skipToken!])
      fetchReport(selectedReport, reportData.skipToken)
    }
  }

  const handlePreviousPage = () => {
    if (skipTokenStack.length <= 1) {
      setSkipTokenStack([])
      fetchReport(selectedReport, null)
      return
    }
    const newStack = skipTokenStack.slice(0, -1)
    setSkipTokenStack(newStack)
    fetchReport(selectedReport, newStack[newStack.length - 1])
  }

  useEffect(() => {
    setIsInteractive(true)
  }, [])

  useEffect(() => {
    if (autoRun) {
      const initialReport = reports.find((report) => report.id === selectedReport)
      if (!initialReport || resolveConsolidatedReport(initialReport.id) || RELATIONSHIP_SCENARIOS[initialReport.id] || getInventoryReportPreset(initialReport.id)) return
      if (initialReport?.requiresConnector || initialReport?.requiresAgentId) return
      handleRunReport()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (selectedReport === 'resources-using-connector') {
      loadConnectorOptions()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedReport])

  const selectedReportInfo = reports.find((r) => r.id === selectedReport)
  const selectedPreset = getInventoryReportPreset(selectedReport)
  const selectedConsolidated = resolveConsolidatedReport(selectedReport)
  const selectedScenario = RELATIONSHIP_SCENARIOS[selectedReport]
  const isModal = !initialSelectedReportId
  const visibleReports = reports.filter(report => {
    const term = reportSearch.trim().toLowerCase()
    return (reportCategory === 'All' || report.category === reportCategory)
      && `${report.name} ${report.description} ${report.category}`.toLowerCase().includes(term)
  })
  const visibleCategories = REPORT_CATEGORIES.filter(category =>
    visibleReports.some(report => report.category === category))
  const allCategoriesExpanded = visibleCategories.length > 0
    && visibleCategories.every(category => expandedCategories.includes(category))
  const updateCatalogFilters = (search: string, category: string) => {
    setReportSearch(search)
    setReportCategory(category)
    // Reveal matches without requiring another click, even in a previously closed group.
    setExpandedCategories(search.trim() || category !== 'All' ? REPORT_CATEGORIES : [])
  }
  const reportHref = inventoryReportHref(selectedReport, requestedTenantId)
  const catalogHref = inventoryReportHref(undefined, requestedTenantId)

  // Column set for the results table, unioned across rows so a key that only
  // appears in later rows still gets a header.
  const reportColumns = useMemo(() => {
    const rows = reportData?.data ?? []
    const keys: string[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      for (const key of Object.keys(row)) {
        if (seen.has(key)) continue
        seen.add(key)
        keys.push(key)
      }
    }
    return keys
  }, [reportData])

  const hasEnvironmentIdColumn = reportColumns.some(isEnvironmentIdKey)

  // Reports project raw environment GUIDs. Resolve them to display names so the
  // table reads like the Power Platform admin center instead of a GUID dump.
  const { data: environmentSummary } = useApiData<EnvironmentSummaryResponse>(
    hasEnvironmentIdColumn ? '/api/power-platform/environments?summary=true' : null
  )

  const environmentNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const environment of environmentSummary?.value ?? []) {
      const guid = typeof environment?.name === 'string' ? environment.name.trim().toLowerCase() : ''
      const displayName = environment?.properties?.displayName?.trim()
      if (guid && displayName) map.set(guid, displayName)
    }
    return map
  }, [environmentSummary])

  // When a report already projects an environment display name, the GUID column
  // is redundant — keep the GUID in the name cell's tooltip instead.
  // `appId` is an internal identifier used to drive the quarantine toggle and
  // is never meant to be shown as its own column.
  const visibleColumns = useMemo(() => {
    let keys = reportColumns.filter((key) => key !== 'appId'
      && !((isAppInventoryReport(selectedReport) || selectedReport === 'm365-agent-flows') && key === 'tenantId'))
    // Code Apps report: the subType is already implied by the report (code apps
    // only), so the column is redundant here — other reports (e.g. Code Apps by
    // Subtype) still show it.
    if (selectedReport === 'code-apps') {
      keys = keys.filter((key) => key !== 'subType')
    }
    // App reports get a labeled type column derived from the resource type and subtype, so managed,
    // App Builder, code, vibe, and unrecognized apps are told apart without reading raw schema values.
    if (isAppInventoryReport(selectedReport) && keys.length > 0 && !keys.includes('appType')) {
      keys = [...keys]
      keys.splice(keys.includes('displayName') ? keys.indexOf('displayName') + 1 : 0, 0, 'appType')
    }
    if (!keys.some(isEnvironmentNameKey)) return keys
    return keys.filter((key) => !isEnvironmentIdKey(key))
  }, [reportColumns, selectedReport])

  const environmentLabel = useCallback(
    (row: ReportRow, key: string, value: unknown): string => {
      const rowEnvironmentId = environmentIdFromRow(row)
      const rawValue = typeof value === 'string' ? value.trim() : ''

      if (isEnvironmentNameKey(key)) {
        return rawValue || environmentNameById.get(rowEnvironmentId.toLowerCase()) || rowEnvironmentId || '-'
      }

      return environmentNameById.get(rawValue.toLowerCase()) || rawValue || '-'
    },
    [environmentNameById]
  )

  const agentFlowColumns = useMemo(() => visibleColumns.map(key => ({
    key, label: isEnvironmentIdKey(key) ? 'Environment' : formatColumnHeader(key),
  })), [visibleColumns])
  const agentFlowValue = useCallback((row: ReportRow, key: string): unknown => {
    if (isEnvironmentIdKey(key) || isEnvironmentNameKey(key)) {
      return environmentLabel(row, key, row[key])
    }
    if (key === 'ownerGuid' && typeof row[key] === 'string' && row[key]) {
      const ownerName = typeof row.ownerName === 'string' ? row.ownerName.trim() : ''
      if (ownerName && ownerName !== '-') return ownerName
    }
    const value = row[key]
    if ((key === 'trigger' || key === 'triggerOperation') && !(typeof value === 'string' && value.trim())) {
      // Inventory leaves connector fields empty for manual, scheduled, and HTTP request triggers.
      return key === 'trigger' ? 'Built-in (manual, scheduled, or HTTP)' : '-'
    }
    return value
  }, [environmentLabel])

  const buildReportTableColumns = (report: ReportData): DataTableColumn<ReportRow>[] => visibleColumns.map((key) => {
    const label = isEnvironmentIdKey(key) ? 'Environment' : formatColumnHeader(key)
    // CSV text for app reports, whose name, type, and environment cells render as controls.
    const appReportExportValue = (row: ReportRow, column: string): unknown => {
      if (column === 'appType') return describePowerAppType(reportRowClassification(selectedReport, row))
      if (column === 'displayName') return inventoryAppName(row)
      if (isEnvironmentIdKey(column) || isEnvironmentNameKey(column)) return environmentLabel(row, column, row[column])
      const value = row[column]
      return value !== null && typeof value === 'object' ? JSON.stringify(value) : value
    }
    return {
      key,
      label,
      header: <span title={key}>{label}</span>,
      className: 'align-top',
      ...(isAppInventoryReport(selectedReport) ? { exportValue: (row: ReportRow) => appReportExportValue(row, key) } : {}),
      cell: (row) => {
        const value: unknown = row[key]

        if (isAppInventoryReport(selectedReport) && key === 'displayName') {
          return (
            <button
              type="button"
              className="portal-btn portal-btn-ghost text-left underline underline-offset-4"
              aria-haspopup="dialog"
              disabled={loading}
              onClick={event => {
                appTriggerRef.current = event.currentTarget
                setAppSelection({ row, report, tenantId: requestedTenantId })
              }}
            >
              {inventoryAppName(row)}
            </button>
          )
        }

        // Environment columns: show the display name, keep the
        // GUID in the tooltip for support scenarios.
        if (isEnvironmentIdKey(key) || isEnvironmentNameKey(key)) {
          return <span title={environmentIdFromRow(row) || undefined}>{environmentLabel(row, key, value)}</span>
        }

        // Connector Count Distribution: render the "apps" column as
        // a list of app names instead of raw JSON.
        if (selectedReport === 'connector-count-distribution' && key === 'apps' && Array.isArray(value)) {
          return (
            <div className="min-w-[20rem] max-w-lg">
              <ConnectorAppUsageList apps={value as DistributionBucketApp[]} />
            </div>
          )
        }

        // Code app subType: show admin-friendly labels instead of
        // the raw inventory schema values (byocApp, powerAppsApp).
        if (key === 'subType' && typeof value === 'string' && value) {
          return formatSubTypeValue(value)
        }

        // Resource type per report for rows that do not carry their own `resourceType`.
        if (key === 'appType' && isAppInventoryReport(selectedReport)) {
          const classification = reportRowClassification(selectedReport, row)
          return (
            <PowerAppKindBadge
              kind={classification.kind}
              label={classification.label}
              detail={classification.kind === 'other' ? '' : classification.detail}
            />
          )
        }

        // Quarantine state: render an actionable toggle for reports
        // that project an `appId` (currently: code-apps). Toggling
        // it left→right (false→true) quarantines/blocks the app;
        // right→left unquarantines it.
        if (selectedReport !== 'app-builder-apps' && selectedReport !== 'power-apps' && key === 'isQuarantined' && typeof row.appId === 'string' && row.appId) {
          const appId = row.appId
          const displayName = typeof row.displayName === 'string' && row.displayName ? row.displayName : appId
          return (
            <QuarantineToggle
              on={value === true}
              busy={quarantineBusyId === appId}
              ariaLabel={`Quarantine ${displayName}`}
              onChange={(next) => handleQuarantineToggle(row, next)}
            />
          )
        }

        // Try to parse JSON strings into structured values for display
        let normalizedValue: unknown = value
        if (typeof value === 'string') {
          const trimmed = value.trim()
          if (
            (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
            (trimmed.startsWith('[') && trimmed.endsWith(']'))
          ) {
            try {
              const parsed = JSON.parse(trimmed)
              if (parsed !== null && typeof parsed === 'object') {
                normalizedValue = parsed
              }
            } catch {
              // leave as string
            }
          }
        }

        if (normalizedValue !== null && typeof normalizedValue === 'object') {
          return (
            <div className="min-w-[18rem] max-w-md">
              <StructuredValue value={normalizedValue} />
            </div>
          )
        }

        // Resolve owner GUIDs to enriched display name (server already joins
        // ownerGuid -> ownerName via Microsoft Graph). Keep raw GUID in tooltip.
        if (key === 'ownerGuid' && typeof value === 'string' && value) {
          const ownerName = typeof row.ownerName === 'string' ? row.ownerName.trim() : ''
          const looksResolved = ownerName && ownerName !== '-' && ownerName.toLowerCase() !== value.toLowerCase()
          if (looksResolved) return <span title={value}>{ownerName}</span>
        }

        return inventoryCellText(key, value)
      },
    }
  })

  const isInventoryFlowReport = selectedReport === 'agent-flows' || selectedReport === 'cloud-flows'

  const selectedReportRequiresConnector = !!selectedReportInfo?.requiresConnector
  const selectedReportRequiresAgentId = !!selectedReportInfo?.requiresAgentId
  const selectedReportSupportsLastUsedDays = !!selectedReportInfo?.supportsLastUsedDays
  const selectedReportSupportsCreatedWithinDays = !!selectedReportInfo?.supportsCreatedWithinDays
  const shownRows = selectedReport === 'power-apps' && appTypeFilter !== 'all'
    ? (reportData?.data ?? []).filter(row => reportRowKind(row) === appTypeFilter)
    : reportData?.data

  return (
    <section aria-label="Inventory reports workspace" className="portal-surface p-4 md:p-6 min-w-0 h-full min-h-0 flex flex-col">
      <div className="mx-auto flex w-full max-w-[1920px] min-w-0 flex-1 min-h-0 flex-col gap-4">
        <PageHeader
          eyebrow="Power Platform"
          title={initialSelectedReportId && selectedReportInfo ? selectedReportInfo.name : 'Inventory Reports'}
          description={initialSelectedReportId && selectedReportInfo
            ? selectedReportInfo.description
            : 'Run tenant-wide inventory and governance reports across apps, flows, agents, connectors, and environments.'}
          icon={ChartBarIcon}
          accent="teal"
          className="mb-0"
        />

      {initialSelectedReportId && <Link href={catalogHref} className="self-start underline">Back to report catalog</Link>}
      {initialSelectedReportId && isAppInventoryReport(selectedReport) && selectedReportInfo && (
        <AppInventoryLinks currentReportId={selectedReport} hrefFor={id => inventoryReportHref(id, requestedTenantId)} />
      )}
      {initialSelectedReportId && !selectedReportInfo && <p role="alert" className="portal-strip rounded-xl border p-4">
        Unknown report ID. Return to the report catalog to choose an available report.
      </p>}
      {initialPresetFiltersError && <p role="alert" className="portal-strip rounded-xl border p-4">{initialPresetFiltersError}</p>}
      {!initialSelectedReportId && (
        <section aria-label="Report catalog" className="portal-card rounded-2xl border p-4 md:p-5">
          <h2 className="text-lg font-semibold">Select a report</h2>
          <p className="portal-standard-muted mt-1 text-sm">
            Expand a category or search for a report. Results open in a full-screen view.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,18rem)]">
            <label className="min-w-0 text-sm font-semibold">
              Search reports
              <input type="search" className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={reportSearch}
                disabled={!isInteractive}
                onChange={event => updateCatalogFilters(event.target.value, reportCategory)} />
            </label>
            <label className="min-w-0 text-sm font-semibold">
              Report category
              <select className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={reportCategory}
                disabled={!isInteractive}
                onChange={event => updateCatalogFilters(reportSearch, event.target.value)}>
                <option value="All">All categories</option>
                {REPORT_CATEGORIES.map(category => <option key={category}>{category}</option>)}
              </select>
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="portal-standard-muted text-sm">{visibleReports.length} of {reports.length} reports</p>
            <div className="flex flex-wrap gap-2">
              {(reportSearch || reportCategory !== 'All') && (
                <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm portal-btn-wrap"
                  onClick={() => updateCatalogFilters('', 'All')}>Clear report filters</button>
              )}
              {visibleCategories.length > 0 && (
                <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm portal-btn-wrap"
                  disabled={!isInteractive}
                  onClick={() => setExpandedCategories(allCategoriesExpanded ? [] : visibleCategories)}>
                  {allCategoriesExpanded ? 'Collapse all categories' : 'Expand all categories'}
                </button>
              )}
            </div>
          </div>
          {visibleReports.length === 0 && <div className="portal-standard-card mt-4 p-4">
            <p>No reports match your search and category.</p>
          </div>}

          <div className="mt-3">
            {visibleCategories.map((category) => {
              const categoryReports = visibleReports.filter((report) => report.category === category)
              const categoryId = `${categoryHeadingPrefix}-${category.replace(/\s+/g, '-')}`
              const expanded = expandedCategories.includes(category)

              return (
                <section key={category} aria-labelledby={categoryId}
                  className="border-t border-[var(--portal-standard-border)]">
                  <h3>
                    <button type="button" id={categoryId}
                      aria-expanded={expanded} aria-controls={`${categoryId}-reports`}
                      disabled={!isInteractive}
                      onClick={() => setExpandedCategories(previous => expanded
                        ? previous.filter(item => item !== category)
                        : [...previous, category])}
                      className="portal-btn portal-btn-ghost portal-btn-wrap w-full min-h-12 text-left">
                      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-sm font-semibold">{category}</span>
                        <span className="portal-standard-muted text-xs font-normal">
                          {categoryReports.length} {categoryReports.length === 1 ? 'report' : 'reports'}
                        </span>
                      </span>
                      <ChevronDownIcon className={`h-4 w-4 shrink-0 ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
                    </button>
                  </h3>
                  <div id={`${categoryId}-reports`} hidden={!expanded}>
                    <div className="grid grid-cols-1 gap-2 pb-4 pt-1 md:grid-cols-2 xl:grid-cols-3">
                      {categoryReports.map((report: Report) => {
                        const isSelected = selectedReport === report.id && reportDialogOpen
                        return (
                          <button
                            key={report.id}
                            type="button"
                            onClick={event => {
                              reportTriggerRef.current = event.currentTarget
                              selectReport(report)
                            }}
                            disabled={!isInteractive || loading}
                            aria-haspopup="dialog"
                            aria-expanded={isSelected}
                            className={`portal-choice-row flex h-full min-w-0 items-start gap-3 rounded-lg p-3 text-left disabled:cursor-not-allowed disabled:opacity-60 ${
                              isSelected ? 'portal-tile-selected' : ''
                            }`}
                          >
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                              <span className="block text-sm font-semibold">{report.name}</span>
                              <span className="portal-standard-muted mt-1 block text-xs leading-5">{report.description}</span>
                              {isSelected && loading && (
                                <span className="relative mt-2 inline-flex items-center gap-2 text-xs font-medium">
                                  <span
                                    className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent"
                                    aria-hidden="true"
                                  />
                                  Loading…
                                </span>
                              )}
                            </span>
                            <ArrowRightCircleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </section>
              )
            })}
          </div>
        </section>
      )}

      {selectedReportInfo && <InventoryReportSurface
        modal={!initialSelectedReportId}
        open={reportDialogOpen}
        onOpenChange={open => {
          if (open) setReportDialogOpen(true)
          else {
            window.history.pushState(null, '', catalogHref)
            closeReport()
          }
        }}
        title={selectedReportInfo?.name ?? 'Inventory Report'}
        description={selectedReportInfo?.description}
        returnFocusRef={reportTriggerRef}
      >
        {(reportDialogOpen || !!initialSelectedReportId) && <a
          href={reportHref}
          className="mb-4 inline-block self-start underline">Direct link to this report</a>}
        {selectedScenario && (reportDialogOpen || !!initialSelectedReportId) && (
          <InventoryRelationshipsReport key={`${selectedReport}:${requestedTenantId ?? 'unresolved'}`}
            requestedTenantId={requestedTenantId} initialScenario={selectedScenario} />
        )}
        {selectedPreset && !initialPresetFiltersError && (reportDialogOpen || !!initialSelectedReportId) && (
          <InventoryPresetReport preset={selectedPreset} requestedTenantId={requestedTenantId}
            initialPresetFilters={initialPresetFilters}
            onApplyFilters={filters => {
              window.history.pushState(null, '', inventoryReportHref(selectedReport, requestedTenantId, filters))
              setPresetFilters(filters)
            }} />
        )}
        {selectedConsolidated && (reportDialogOpen || !!initialSelectedReportId) && (
          <InventoryConsolidatedReport reportId={selectedConsolidated.id} requestedTenantId={requestedTenantId}
            initialFilters={initialConsolidatedFilters} initialError={initialConsolidatedFiltersError}
            onApplyFilters={filters => {
              window.history.pushState(null, '', inventoryReportHref(selectedReport, requestedTenantId, filters))
            }} />
        )}
        {selectedReportRequiresConnector && (
          <div className="portal-standard-card mb-6 p-5">
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div className="flex-1">
                <label htmlFor="connector-filter" className="mb-2 block text-sm font-semibold">
                  Connector
                </label>
                <select
                  id="connector-filter"
                  value={selectedConnectorId}
                  onChange={(event) => {
                    setSelectedConnectorId(event.target.value)
                    setReportData(null)
                    setSkipTokenStack([])
                  }}
                  disabled={connectorOptionsLoading || loading || connectorOptions.length === 0}
                  className="portal-input w-full px-3 py-2"
                >
                  {connectorOptionsLoading ? (
                    <option value="">Loading connectors…</option>
                  ) : connectorOptions.length === 0 ? (
                    <option value="">No connectors found</option>
                  ) : (
                    connectorOptions.map((option) => (
                      <option key={option.connectorId} value={option.connectorId} title={option.connectorId}>
                        {connectorLabel(option.connectorId)} ({option.ResourceCount ?? 0} resources)
                      </option>
                    ))
                  )}
                </select>
                {selectedConnectorId && (
                  <p className="portal-standard-muted mt-2 break-all text-xs">{selectedConnectorId}</p>
                )}
                {connectorOptionsError && (
                  <p className="mt-2 text-sm text-(--portal-standard-warning-text)">{connectorOptionsError}</p>
                )}
              </div>
              <button
                type="button"
                onClick={handleRunReport}
                disabled={loading || connectorOptionsLoading || !selectedConnectorId}
                className="portal-btn portal-btn-primary"
              >
                {loading ? 'Loading…' : 'Run Report'}
              </button>
            </div>
          </div>
        )}

      {selectedReportSupportsLastUsedDays && (
        <div className="portal-standard-card mb-6 p-5">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="flex-1">
              <label htmlFor="last-used-days" className="mb-2 block text-sm font-semibold">
                Activity window
              </label>
              <select
                id="last-used-days"
                value={staleDays}
                onChange={(event) => {
                  setStaleDays(parseInt(event.target.value, 10))
                  setReportData(null)
                  setSkipTokenStack([])
                }}
                disabled={loading}
                className="portal-input w-full px-3 py-2"
              >
                <option value={7}>Last 7 days</option>
                <option value={14}>Last 14 days</option>
                <option value={30}>Last 30 days</option>
                <option value={60}>Last 60 days</option>
                <option value={90}>Last 90 days</option>
                <option value={180}>Last 180 days</option>
              </select>
              <p className="portal-standard-muted mt-2 text-xs">
                Last Used reflects end-user activity (app launches, flow runs, agent sessions). Usage data collection
                started mid-May 2026; resources last used before that date show no value until used again. Data has a
                24-hour processing delay. Agent usage is not yet available in Private Preview.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRunReport}
              disabled={loading}
              className="portal-btn portal-btn-primary"
            >
              {loading ? 'Loading…' : 'Run Report'}
            </button>
          </div>
        </div>
      )}

      {selectedReportRequiresAgentId && (
        <div className="portal-standard-card mb-6 p-5">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="flex-1">
              <label htmlFor="agent-id" className="mb-2 block text-sm font-semibold">
                Agent ID
              </label>
              <input
                id="agent-id"
                type="text"
                inputMode="text"
                autoComplete="off"
                spellCheck={false}
                value={agentIdInput}
                placeholder="00000000-0000-0000-0000-000000000000"
                onChange={(event) => {
                  setAgentIdInput(event.target.value)
                  setReportData(null)
                  setSkipTokenStack([])
                }}
                disabled={loading}
                className="portal-input w-full px-3 py-2"
              />
              <p className="portal-standard-muted mt-2 text-xs">
                Find the agent ID in the Copilot Studio URL while viewing the agent, or in the Agent ID column of the
                Copilot Studio Agents report.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRunReport}
              disabled={loading || !GUID_PATTERN.test(agentIdInput.trim())}
              className="portal-btn portal-btn-primary"
            >
              {loading ? 'Loading…' : 'Run Report'}
            </button>
          </div>
        </div>
      )}

      {selectedReportSupportsCreatedWithinDays && (
        <div className="portal-standard-card mb-6 p-5">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="flex-1">
              <label htmlFor="created-within-days" className="mb-2 block text-sm font-semibold">
                Created within
              </label>
              <select
                id="created-within-days"
                value={createdWithinDays}
                onChange={(event) => {
                  setCreatedWithinDays(parseInt(event.target.value, 10))
                  setReportData(null)
                  setSkipTokenStack([])
                }}
                disabled={loading}
                className="portal-input w-full px-3 py-2"
              >
                <option value={1}>Past 24 hours</option>
                <option value={7}>Past 7 days</option>
                <option value={14}>Past 14 days</option>
                <option value={30}>Past 30 days</option>
                <option value={90}>Past 90 days</option>
                <option value={180}>Past 180 days</option>
                <option value={365}>Past year</option>
              </select>
              <p className="portal-standard-muted mt-2 text-xs">
                Filters on properties.createdAt. Use the 24-hour window to review what makers built since yesterday.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRunReport}
              disabled={loading}
              className="portal-btn portal-btn-primary"
            >
              {loading ? 'Loading…' : 'Run Report'}
            </button>
          </div>
        </div>
      )}

      {error && (
        errorAdminRequired ? (
          <div role="alert" className="mb-6 rounded-xl border border-(--portal-standard-warning-text)/70 bg-(--portal-standard-warning-bg)/90 p-4">
            <div className="mb-1 font-semibold text-(--portal-standard-warning-text)">Power Platform Administrator role required</div>
            <div className="mb-2 text-sm text-(--portal-standard-warning-text)">
              {errorDetail || 'This report calls a tenant admin API. Your account needs the Power Platform Administrator, Dynamics 365 Administrator, or Global Administrator directory role.'}
            </div>
            <div className="text-xs text-(--portal-standard-warning-text)/90">
              After the role is assigned (activate it via PIM if applicable), sign out of the portal and sign back in so a fresh token is issued.
            </div>
          </div>
        ) : (
          <div role="alert" className="mb-6 rounded-xl border border-(--portal-standard-danger-text)/70 bg-(--portal-standard-danger-bg)/90 p-4">
            <div className="mb-1 font-semibold text-(--portal-standard-danger-text)">Error</div>
            <div className="text-sm text-(--portal-standard-danger-text)">{error}</div>
            {errorDetail && (
              <div className="mt-2 text-xs text-(--portal-standard-danger-text)/80">{errorDetail}</div>
            )}
          </div>
        )
      )}

      {loading && !reportData && !error && (
        <div role="status" aria-live="polite" className="portal-standard-card mb-6 p-5">
          <div className="flex items-center gap-3">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-(--portal-standard-focus) border-t-transparent" aria-hidden="true" />
            <div>
              <div className="font-medium">Loading {selectedReportInfo?.name ?? 'report'}…</div>
              <div className="portal-standard-muted text-sm">Large tenant inventory reports can take a little while.</div>
            </div>
          </div>
        </div>
      )}

      {reportData && (
        <div className={isModal ? 'flex-1 min-h-0 flex flex-col' : 'shrink-0 flex flex-col'}>
          <div
            className={
              isModal
                ? 'flex-1 min-h-0 flex flex-col'
                : 'portal-card flex flex-col rounded-2xl border p-6'
            }
          >
            <div className={`flex flex-wrap items-center gap-3 ${isModal ? 'justify-end' : 'justify-between'} mb-4`}>
              {!isModal && (
                <h2 className="text-lg font-semibold">{selectedReportInfo?.name}</h2>
              )}
              <div className="flex items-center gap-3">
                <span className="portal-pill inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold">
                  {isInventoryFlowReport
                    ? `${(reportData.data?.length ?? 0).toLocaleString()} loaded results`
                    : `${(reportData.count || reportData.data?.length || 0).toLocaleString()} results`}
                </span>
                <button
                  type="button"
                  onClick={handleRunReport}
                  disabled={loading}
                  className="portal-btn portal-btn-secondary portal-btn-sm"
                >
                  <ArrowPathIcon
                    className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  {loading ? 'Loading…' : 'Refresh'}
                </button>
              </div>
            </div>

            {reportData.warning && (
              <div className="mb-4 rounded-xl border border-(--portal-standard-warning-text)/70 bg-(--portal-standard-warning-bg)/90 p-3 text-sm text-(--portal-standard-warning-text)">
                ⚠️ {reportData.warning}
              </div>
            )}

            {quarantineError && (
              <div
                role="alert"
                className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-(--portal-standard-danger-text)/70 bg-(--portal-standard-danger-bg)/90 p-3 text-sm text-(--portal-standard-danger-text)"
              >
                <span>{quarantineError}</span>
                <button
                  type="button"
                  onClick={() => setQuarantineError(null)}
                  className="shrink-0 font-medium text-(--portal-standard-danger-text) transition-colors hover:text-(--portal-standard-danger-text) hover:underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            {selectedReport === 'power-apps' && reportData.data && reportData.data.length > 0 && (
              <AppTypeFilter
                rows={reportData.data}
                value={appTypeFilter}
                onChange={setAppTypeFilter}
                hasMore={!!reportData.hasMore}
              />
            )}

            {reportData.data && reportData.data.length > 0 ? isInventoryFlowReport ? (
              <InventoryResultsTable
                key={requestedTenantId ?? 'unresolved'}
                rows={reportData.data} columns={agentFlowColumns}
                view={inventoryFlowTableView} onViewChange={setInventoryFlowTableView}
                getValue={agentFlowValue} loading={loading}
                caption={`${selectedReportInfo?.name ?? 'Flow'} results`}
                emptyMessage={`No ${selectedReportInfo?.name?.toLocaleLowerCase() ?? 'flow'} match these filters on this page. Clear filters or check another page.`}
              />
            ) : (
              <DataTable
                caption={`${selectedReportInfo?.name ?? 'Inventory report'} results`}
                columns={buildReportTableColumns(reportData)}
                rows={shownRows ?? reportData.data}
                getRowKey={(_, idx) => String(idx)}
                exportFileName={isAppInventoryReport(selectedReport) ? `${selectedReport}.csv` : undefined}
                className={isModal ? 'flex-1 min-h-0' : undefined}
                scrollRegion={{ label: `${selectedReportInfo?.name ?? 'Inventory report'} results table`, maxHeight: isModal ? '60vh' : 'none' }}
              />
            ) : (
              <div className="portal-standard-card flex flex-col items-center px-6 py-10 text-center">
                <span className="portal-tile-icon mb-4 inline-flex h-14 w-14 items-center justify-center rounded-xl border">
                  <InboxIcon className="h-7 w-7 text-(--portal-standard-muted)" aria-hidden="true" />
                </span>
                <div className="font-semibold">
                  {reportData.truncated
                    ? 'Query timed out — no results returned'
                    : 'No data available'}
                </div>
                <div className="portal-standard-muted mt-1 max-w-md text-sm">
                  {reportData.truncated
                    ? 'The Power Platform query timed out. Try again or select a different report.'
                    : 'This report returned no results for your tenant.'}
                </div>
                <button
                  type="button"
                  onClick={handleRunReport}
                  disabled={loading}
                  className="portal-btn portal-btn-primary portal-btn-sm mt-4"
                >
                  <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Try again
                </button>
              </div>
            )}

            {reportData.data && reportData.data.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[color:var(--portal-standard-border)] pt-4">
                <div className="portal-standard-muted text-sm">
                  {isInventoryFlowReport ? 'Loaded' : 'Showing'} {reportData.data?.length || 0} results{' '}
                  {skipTokenStack.length > 0 ? `(page ${skipTokenStack.length + 1})` : ''}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handlePreviousPage}
                    disabled={skipTokenStack.length === 0 || loading}
                    className="portal-btn portal-btn-secondary portal-btn-sm"
                  >
                    ← Previous
                  </button>
                  <button
                    type="button"
                    onClick={handleNextPage}
                    disabled={!reportData.hasMore || loading}
                    className="portal-btn portal-btn-secondary portal-btn-sm"
                  >
                    {loading ? 'Loading…' : 'Next 100 →'}
                  </button>
                </div>
              </div>
            )}

            {reportData.totalRecords && (
              <div className="mt-4 border-t border-[color:var(--portal-standard-border)] pt-4 text-sm">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="portal-standard-muted">
                    Total records: {reportData.totalRecords.toLocaleString()}
                  </span>
                  {reportData.resultTruncated && (
                    <span className="portal-standard-status portal-standard-status-warning">
                      Results truncated
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      <InventoryAppDetails
        row={selectedApp}
        reportId={selectedReport}
        environmentName={selectedApp
          ? environmentNameById.get(environmentIdFromRow(selectedApp).toLowerCase())
          : undefined}
        onClose={() => setAppSelection(null)}
        returnFocusRef={appTriggerRef}
      />
      </InventoryReportSurface>}
      </div>
    </section>
  )
}
