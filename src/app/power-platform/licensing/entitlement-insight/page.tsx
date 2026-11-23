'use client'
import UserNameWithPresence from '@/components/UserNameWithPresence'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowPathIcon, FunnelIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { fetcher } from '@/lib/apiClient'
import PageHeader from '@/app/components/PageHeader'
import EntraUserPicker, { type EntraUser } from '@/app/microsoft365/activity/EntraUserPicker'
import { formatAbsoluteDateTime } from '@/lib/time'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

/**
 * Entitlement Insight explorer.
 *
 * Reports tenant user consumption and resources consumed by a selected user.
 * The other documented operations are not exposed here until their reported
 * live failures can be reproduced and repaired.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/entitlement-insight
 */

// ── Shared response shapes (mirrors src/lib/power-platform/entitlementInsight.ts) ──

interface PagedResponse<T> {
  '@odata.count'?: number
  continuationtoken?: string
  nextPage?: string
  pagingUnsupported?: boolean
  value: T[]
}

interface TenantCapacityConsumptionSnapshot {
  asOfDate: string
  consumed: number
  environmentId: string
  metadata: Record<string, unknown> | null
  resourceId: string
  tenantId: string
  unit: string
}

interface TenantResourceModel {
  resources: TenantCapacityConsumptionSnapshot[]
}

interface TenantCapacityConsumptionUserSnapshot {
  asOfDate: string
  consumed: number
  environmentId: string
  metadata: Record<string, unknown> | null
  tenantId: string
  unit: string
  userId: string
}

interface TenantUserModel {
  users: TenantCapacityConsumptionUserSnapshot[]
}

// ── Environment display names ──

interface EnvironmentSummary {
  id?: string
  name?: string
  properties?: { displayName?: string }
}

interface EnvironmentOption {
  id: string
  label: string
}

// ── Common well-known entitlement IDs (suggestions only — any ID is accepted) ──

const KNOWN_ENTITLEMENTS = [
  'MCSMessages',
  'DBStorage',
  'FileStorage',
  'LogStorage',
  'AddOnDbStorage',
  'AddOnFileStorage',
  'AddOnLogStorage',
]

const USER_FIELD_ID = 'entitlement-user-field'
const USER_PROMPT_ID = 'entitlement-user-prompt'

type TabId = 'tenantUsers' | 'userResources'

interface TabDef {
  id: TabId
  label: string
  description: string
  needsUserId?: boolean
}

const TABS: TabDef[] = [
  {
    id: 'tenantUsers',
    label: 'Tenant Users',
    description: 'Every user consuming this entitlement across the tenant.',
  },
  {
    id: 'userResources',
    label: 'Resources by User',
    description: 'Select a user to automatically load their resource-level consumption.',
    needsUserId: true,
  },
]

interface TabState {
  queryKey: string
  rows: Record<string, unknown>[]
  columns: string[]
  odataCount: number | null
  continuationToken: string | null
  nextPage: string | null
  pagingUnsupported: boolean
  loading: boolean
  error: string | null
  loaded: boolean
}

const EMPTY_TAB_STATE: TabState = {
  queryKey: '',
  rows: [],
  columns: [],
  odataCount: null,
  continuationToken: null,
  nextPage: null,
  pagingUnsupported: false,
  loading: false,
  error: null,
  loaded: false,
}

function defaultFromDate(): string {
  const d = new Date()
  d.setDate(d.getDate() - 30)
  return d.toISOString().split('T')[0]
}

function defaultToDate(): string {
  return new Date().toISOString().split('T')[0]
}

function formatDate(value: unknown): string {
  if (typeof value !== 'string' || !value) return '—'
  return formatAbsoluteDateTime(value)
}

function formatCell(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (key.toLowerCase().includes('date')) return formatDate(value)
  if (typeof value === 'number') return value.toLocaleString()
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function displayUnit(value: unknown, entitlementId: string): string {
  if (entitlementId.trim() === 'MCSMessages' && value === 'Messages') return 'Credits'
  return formatCell('unit', value)
}

/** Prefix applied to columns produced by expanding a row's `metadata` object. */
const METADATA_PREFIX = 'metadata.'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Replaces a row's raw `metadata` object with individual `metadata.<key>` fields so
 * the table can render each metadata value as its own column instead of a JSON blob.
 * Non-object metadata (missing, null, or a primitive/array) is dropped since there
 * are no keys to expand.
 */
function expandMetadata(row: Record<string, unknown>): Record<string, unknown> {
  const { metadata, ...rest } = row
  if (!isPlainObject(metadata)) return rest

  const expanded: Record<string, unknown> = { ...rest }
  for (const [key, value] of Object.entries(metadata)) {
    expanded[`${METADATA_PREFIX}${key}`] = value
  }
  return expanded
}

/** Turns a paged response's `value` array into flat table rows for whichever shape the tab returns. */
function flattenRows(tab: TabId, value: unknown[]): Record<string, unknown>[] {
  const rows = ((): Record<string, unknown>[] => {
    switch (tab) {
      case 'tenantUsers':
        return (value as TenantUserModel[]).flatMap((model) =>
          (model.users ?? []).map((user) => ({ ...user }))
        )
      case 'userResources':
        return (value as TenantResourceModel[]).flatMap((model) =>
          (model.resources ?? []).map((resource) => ({ ...resource }))
        )
      default:
        return []
    }
  })()

  return rows.map(expandMetadata)
}

/** Converts a `metadata.<camelCase>` column key into a readable header label. */
function metadataColumnLabel(col: string): string {
  const key = col.slice(METADATA_PREFIX.length)
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/** Column label for any column, including dynamically discovered `metadata.<key>` columns. */
function columnLabel(col: string): string {
  if (COLUMN_LABELS[col]) return COLUMN_LABELS[col]
  if (col.startsWith(METADATA_PREFIX)) return metadataColumnLabel(col)
  return col
}

/**
 * Builds the column list for a tab from its base columns plus every `metadata.<key>`
 * field discovered on the current rows, so metadata keys that vary by entitlement or
 * resource show up automatically instead of collapsing into one JSON column.
 */
function computeColumns(tab: TabId, rows: Record<string, unknown>[]): string[] {
  const base = COLUMN_ORDER[tab].filter((col) => col !== 'metadata')
  const metadataKeys = new Set<string>()
  const additionalKeys = new Set<string>()
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (key.startsWith(METADATA_PREFIX)) metadataKeys.add(key)
      else if (!base.includes(key) && !['tenantId', 'lastRefreshedDate', 'asOfDate'].includes(key)) additionalKeys.add(key)
    }
  }
  const sortedMetadataKeys = Array.from(metadataKeys).sort((a, b) => a.localeCompare(b))

  // Non Billable Quantity reads alongside the Consumed count, so pin it directly
  // after Consumed instead of letting it fall into alphabetical metadata order.
  const nonBillableKeys = sortedMetadataKeys.filter(key =>
    ['metadata.nonbillablequantity', 'metadata.nonbillableconsumed'].includes(key.toLowerCase()))
  const consumedIndex = base.indexOf('consumed')
  if (consumedIndex !== -1 && nonBillableKeys.length) {
    const columns = [...base]
    columns.splice(consumedIndex + 1, 0, ...nonBillableKeys)
    const remainingMetadataKeys = sortedMetadataKeys.filter(key => !nonBillableKeys.includes(key))
    return [...columns, ...remainingMetadataKeys, ...additionalKeys]
  }

  return [...base, ...sortedMetadataKeys, ...additionalKeys]
}

const COLUMN_ORDER: Record<TabId, string[]> = {
  tenantUsers: ['userId', 'environmentId', 'consumed', 'unit', 'asOfDate', 'metadata'],
  userResources: ['environmentId', 'resourceId', 'consumed', 'unit', 'asOfDate', 'metadata'],
}

const COLUMN_LABELS: Record<string, string> = {
  resourceId: 'Resource ID',
  environmentId: 'Environment Name',
  consumed: 'Consumed',
  unit: 'Unit',
  metadata: 'Metadata',
  userId: 'User',
  asOfDate: 'As Of',
}

function buildQueryUrl(
  tab: TabId,
  params: {
    entitlementId: string
    fromDate: string
    toDate: string
    userId: string
    continuationToken?: string | null
    nextPage?: string | null
  }
): string | null {
  const search = new URLSearchParams({
    entitlementId: params.entitlementId,
    fromDate: params.fromDate,
    toDate: params.toDate,
  })
  if (params.continuationToken) search.set('continuationToken', params.continuationToken)
  if (params.nextPage) search.set('nextPage', params.nextPage)

  switch (tab) {
    case 'tenantUsers':
      return `/api/power-platform/licensing/entitlement-insight/tenant-users?${search.toString()}`
    case 'userResources':
      if (!params.userId) return null
      search.set('userId', params.userId)
      return `/api/power-platform/licensing/entitlement-insight/user-resources?${search.toString()}`
    default:
      return null
  }
}

export default function EntitlementInsightPage() {
  const [entitlementId, setEntitlementId] = useState('MCSMessages')
  const [fromDate, setFromDate] = useState(defaultFromDate())
  const [toDate, setToDate] = useState(defaultToDate())
  const [selectedUser, setSelectedUser] = useState<EntraUser | null>(null)
  const userId = selectedUser?.id ?? ''
  const selectedUserLabel = selectedUser?.displayName || selectedUser?.userPrincipalName || userId
  const [activeTab, setActiveTab] = useState<TabId>('tenantUsers')
  const requests = useRef(new Map<TabId, AbortController>())
  const scopeKey = JSON.stringify([entitlementId.trim(), fromDate, toDate, userId])
  // Each query attempt without a user gets a new object so focus moves after the
  // prompt and its ARIA state have rendered; any scope change retires the prompt.
  const [userPrompt, setUserPrompt] = useState<{ scope: string } | null>(null)

  useEffect(() => {
    if (userPrompt) document.querySelector<HTMLElement>(`#${USER_FIELD_ID} [role="combobox"]`)?.focus()
  }, [userPrompt])

  useEffect(() => {
    const pending = requests.current
    return () => {
      for (const controller of pending.values()) controller.abort()
      pending.clear()
    }
  }, [scopeKey])

  const [tabStates, setTabStates] = useState<Record<TabId, TabState>>({
    tenantUsers: { ...EMPTY_TAB_STATE },
    userResources: { ...EMPTY_TAB_STATE },
  })

  useEffect(() => {
    setTabStates(prev => {
      const next = { ...prev }
      for (const tab of TABS) next[tab.id] = { ...EMPTY_TAB_STATE }
      return next
    })
    setUserPrompt(null)
  }, [scopeKey])

  // Resolve environment IDs in both reports without making name lookup a
  // prerequisite for querying consumption.
  const [environmentOptions, setEnvironmentOptions] = useState<EnvironmentOption[]>([])
  const [environmentsError, setEnvironmentsError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/power-platform/environments?summary=true')
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to load environment names. Retry after checking your access.')
        return res.json()
      })
      .then((json: { value?: EnvironmentSummary[]; error?: string }) => {
        if (cancelled) return
        const options = (json.value ?? [])
          .map((env) => {
            const id = String(env.name ?? env.id ?? '').split('/').filter(Boolean).pop() ?? ''
            if (!id) return null
            return { id, label: env.properties?.displayName || id }
          })
          .filter((opt): opt is EnvironmentOption => opt !== null)
          .sort((a, b) => a.label.localeCompare(b.label))
        setEnvironmentOptions(options)
        setEnvironmentsError(null)
      })
      .catch((err) => {
        if (!cancelled) setEnvironmentsError(err instanceof Error ? err.message : 'Failed to load environments')
      })
    return () => {
      cancelled = true
    }
  }, [])

  const environmentNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const opt of environmentOptions) map.set(opt.id, opt.label)
    return map
  }, [environmentOptions])

  const activeDef = useMemo(() => TABS.find((t) => t.id === activeTab)!, [activeTab])
  const state = tabStates[activeTab].queryKey === scopeKey ? tabStates[activeTab] : EMPTY_TAB_STATE
  const showUserPrompt = activeDef.needsUserId === true && !userId && userPrompt?.scope === scopeKey

  // Rows for the "Tenant Users" tab carry a raw Entra
  // object ID in `userId`. Resolve those GUIDs to display names in batches so
  // the table shows a name instead of a GUID, falling back to the raw ID if
  // the lookup fails or the user has been deleted.
  const [userDisplayNameById, setUserDisplayNameById] = useState<Map<string, string>>(new Map())

  useEffect(() => {
    if (!state.columns.includes('userId')) return
    const ids = Array.from(
      new Set(
        state.rows
          .map((row) => String(row.userId ?? '').trim())
          .filter((id) => id && !userDisplayNameById.has(id.toLowerCase()))
      )
    )
    if (ids.length === 0) return

    let cancelled = false
    fetcher<{ map?: Record<string, { displayName?: string; userPrincipalName?: string }> }>('/api/graph/get-users-by-ids', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ids.slice(0, 1000) }),
    })
      .then((json) => {
        const map = json.map
        if (cancelled || !map) return
        setUserDisplayNameById((prev) => {
          const next = new Map(prev)
          for (const [id, user] of Object.entries(map)) {
            const name = user.displayName || user.userPrincipalName
            if (name) next.set(id.toLowerCase(), name)
          }
          return next
        })
      })
      .catch(() => {
        // Non-fatal — the table falls back to the raw GUID.
      })

    return () => {
      cancelled = true
    }
  }, [state.rows, state.columns, userDisplayNameById])

  const runQuery = useCallback(
    async (tab: TabId, append: boolean) => {
      const current = tabStates[tab].queryKey === scopeKey ? tabStates[tab] : EMPTY_TAB_STATE
      if (append && !current.continuationToken && !current.nextPage) return
      const url = buildQueryUrl(tab, {
        entitlementId: entitlementId.trim(),
        fromDate,
        toDate,
        userId: userId.trim(),
        continuationToken: append ? current.continuationToken : null,
        nextPage: append ? current.nextPage : null,
      })

      if (fromDate > toDate) {
        setTabStates(prev => ({
          ...prev, [tab]: { ...EMPTY_TAB_STATE, queryKey: scopeKey, error: 'From Date must be on or before To Date.' },
        }))
        return
      }
      if (TABS.find((def) => def.id === tab)?.needsUserId && !userId.trim()) {
        setUserPrompt({ scope: scopeKey })
        return
      }
      if (!url) {
        setTabStates((prev) => ({
          ...prev,
          [tab]: {
            ...prev[tab],
            queryKey: scopeKey,
            error: 'The report could not be built from the current query parameters. Check the fields above and try again.',
          },
        }))
        return
      }

      requests.current.get(tab)?.abort()
      const controller = new AbortController()
      requests.current.set(tab, controller)
      setTabStates((prev) => ({ ...prev, [tab]: { ...current, queryKey: scopeKey, loading: true, error: null } }))

      try {
        const res = await fetch(url, { signal: controller.signal, cache: 'no-store' })
        const json = await res.json()
        if (!res.ok) {
          throw new Error(json?.error || `Request failed (${res.status})`)
        }

        const paged = json as PagedResponse<unknown>
        if (!Array.isArray(paged.value)) throw new Error('The report returned an invalid response. Refresh to retry.')
        if (append && ((paged.continuationtoken && paged.continuationtoken === current.continuationToken) ||
            (paged.nextPage && paged.nextPage === current.nextPage))) {
          throw new Error('The report returned a repeated continuation token. Refresh to retry.')
        }
        const newRows = flattenRows(tab, paged.value)
        if (controller.signal.aborted) return

        setTabStates((prev) => {
          const rows = append ? [...current.rows, ...newRows] : newRows
          return {
            ...prev,
            [tab]: {
              queryKey: scopeKey,
              rows,
              columns: computeColumns(tab, rows),
              odataCount: typeof paged['@odata.count'] === 'number' ? paged['@odata.count']! : null,
              continuationToken: paged.continuationtoken ?? null,
              nextPage: paged.nextPage ?? null,
              pagingUnsupported: paged.pagingUnsupported === true,
              loading: false,
              error: null,
              loaded: true,
            },
          }
        })
      } catch (err) {
        if (controller.signal.aborted) return
        setTabStates((prev) => ({
          ...prev,
          [tab]: {
            ...prev[tab],
            loading: false,
            error: err instanceof Error ? err.message : 'Failed to fetch data',
          },
        }))
      }
    },
    [tabStates, entitlementId, fromDate, toDate, userId, scopeKey]
  )

  const handleQuery = (e: React.FormEvent) => {
    e.preventDefault()
    runQuery(activeTab, false)
  }

  useEffect(() => {
    if (activeTab !== 'userResources' || !userId || !entitlementId.trim() || !fromDate || !toDate) return
    // A query key also records a failed attempt, so errors wait for an explicit retry.
    if (tabStates.userResources.queryKey === scopeKey) return
    void runQuery('userResources', false)
  }, [activeTab, userId, entitlementId, fromDate, toDate, tabStates.userResources.queryKey, scopeKey, runQuery])

  function showUserResources(id: string, displayName: string) {
    setSelectedUser({ id, displayName })
    setActiveTab('userResources')
    document.getElementById('entitlement-tab-userResources')?.focus()
  }

  const resultColumns: DataTableColumn<Record<string, unknown>>[] = state.columns.map((col) => {
    const isId = col !== 'environmentId' && col !== 'userId' && col.toLowerCase().includes('id')
    const displayFor = (value: unknown): string =>
      col === 'environmentId'
        ? environmentNameById.get(String(value ?? '')) ?? formatCell(col, value)
        : col === 'userId'
          ? userDisplayNameById.get(String(value ?? '').toLowerCase()) ?? formatCell(col, value)
          : col === 'unit'
            ? displayUnit(value, entitlementId)
            : formatCell(col, value)
    return {
      key: col,
      header: columnLabel(col),
      className: isId ? 'font-mono text-xs wrap-anywhere' : 'whitespace-nowrap',
      exportValue: (row) => displayFor(row[col]),
      cell: (row) => {
        const value = row[col]
        const display = displayFor(value)
        const cell = col === 'userId' && typeof value === 'string' && value ? (
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            aria-label={`View resources for ${display}`}
            onClick={() => showUserResources(value, display)}
          >
            {display}
          </button>
        ) : display
        const presenceUserId = col === 'userId' && typeof value === 'string' && userDisplayNameById.has(value.toLowerCase())
          ? value
          : undefined
        return presenceUserId
          ? <UserNameWithPresence userId={presenceUserId}>{cell}</UserNameWithPresence>
          : cell
      },
    }
  })

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Entitlement Insight"
        description="Tenant user consumption and resource-level usage for a selected user."
        icon={MagnifyingGlassIcon}
        accent="teal"
      />

      {/* Common query parameters */}
      <div className="portal-card rounded-2xl border border-white/10 p-4 sm:p-6">
        <div className="flex items-center gap-2 mb-4">
          <FunnelIcon className="h-5 w-5 text-(--portal-standard-muted)" />
          <h2 className="text-base font-semibold text-(--portal-standard-text)">Query Parameters</h2>
        </div>
        <form onSubmit={handleQuery} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="entitlement-id" className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Entitlement ID <span className="text-(--portal-standard-danger-text)">*</span>
              </label>
              <input
                id="entitlement-id"
                type="text"
                list="entitlement-insight-known-ids"
                value={entitlementId}
                onChange={(e) => setEntitlementId(e.target.value)}
                required
                placeholder="MCSMessages"
                className="portal-input w-full rounded-md px-3 py-2 text-sm"
              />
              <datalist id="entitlement-insight-known-ids">
                {KNOWN_ENTITLEMENTS.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
            </div>
            <div>
              <label htmlFor="entitlement-from" className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                From Date <span className="text-(--portal-standard-danger-text)">*</span>
              </label>
              <input
                id="entitlement-from"
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                required
                className="portal-input w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="entitlement-to" className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                To Date <span className="text-(--portal-standard-danger-text)">*</span>
              </label>
              <input
                id="entitlement-to"
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                required
                className="portal-input w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          {activeDef.needsUserId && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div id={USER_FIELD_ID}>
                <EntraUserPicker
                  value={selectedUser}
                  onChange={setSelectedUser}
                  label="User"
                  placeholder="Start typing a name or UPN (3+ characters)…"
                  aria-describedby={showUserPrompt ? `${USER_PROMPT_ID} entitlement-user-help` : 'entitlement-user-help'}
                  aria-invalid={showUserPrompt || undefined}
                />
                {showUserPrompt && (
                  <p id={USER_PROMPT_ID} className="mt-1 text-sm font-medium">
                    Select a user to load their resource consumption.
                  </p>
                )}
                <p id="entitlement-user-help" className="mt-1 text-xs">
                  Selecting a user loads their consumption for the entitlement and dates above.
                </p>
              </div>
            </div>
          )}

          <div className="flex items-center gap-3">
            <button type="submit" disabled={state.loading} className="portal-btn portal-btn-primary">
              {state.loading ? (
                <ArrowPathIcon className="h-4 w-4 animate-spin" />
              ) : (
                <MagnifyingGlassIcon className="h-4 w-4" />
              )}
              {state.loading ? 'Loading…' : 'Query'}
            </button>
            {state.loaded && (
              <button
                type="button"
                onClick={() => runQuery(activeTab, false)}
                disabled={state.loading}
                className="portal-btn portal-btn-secondary"
              >
                <ArrowPathIcon className="h-4 w-4" />
                Refresh
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Tabs */}
      <div role="tablist" aria-label="Entitlement Insight operations" className="flex flex-wrap gap-2">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`entitlement-tab-${tab.id}`}
            aria-controls="entitlement-results"
            aria-selected={activeTab === tab.id}
            tabIndex={activeTab === tab.id ? 0 : -1}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(event) => {
              const index = TABS.findIndex(item => item.id === tab.id)
              const nextIndex = event.key === 'ArrowRight' ? (index + 1) % TABS.length
                : event.key === 'ArrowLeft' ? (index + TABS.length - 1) % TABS.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1 : null
              if (nextIndex === null) return
              event.preventDefault()
              const next = TABS[nextIndex].id
              setActiveTab(next)
              document.getElementById(`entitlement-tab-${next}`)?.focus()
            }}
            className={`portal-btn ${activeTab === tab.id ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <p className="text-sm text-(--portal-standard-muted) -mt-2">{activeDef.description}</p>
      <p className="text-sm text-(--portal-standard-muted)">
        Usage is delayed, not real time. A resource can have separate rows for dates, channels, and features.
        Missing optional model, tool, or knowledge-source details can reflect the source telemetry.
      </p>
      <p className="text-sm">
        For additional licensing and capacity reports, open the{' '}
        <a href="https://admin.powerplatform.microsoft.com/" target="_blank" rel="noopener noreferrer" className="underline">
          Power Platform admin center
        </a>.
      </p>
      {environmentsError && <p role="status" className="text-sm">{environmentsError} Environment IDs are shown when names are unavailable.</p>}

      <div id="entitlement-results" role="tabpanel" aria-labelledby={`entitlement-tab-${activeTab}`} aria-busy={state.loading}>
      {activeTab === 'userResources' && selectedUser && (
        <div className="portal-strip rounded-xl p-4 mb-4 space-y-1 break-words">
          <h2 className="text-base font-semibold">Consumption for {selectedUserLabel}</h2>
          {selectedUser.userPrincipalName && <p className="text-sm">{selectedUser.userPrincipalName}</p>}
          <p className="text-sm">
            {entitlementId.trim()} | {fromDate} to {toDate} | All environments
          </p>
        </div>
      )}
      {activeTab === 'userResources' && state.loading && (
        <p role="status" className="portal-strip rounded-xl p-4 mb-4">
          Loading resource consumption for {selectedUserLabel}...
        </p>
      )}
      {/* Error */}
      {state.error && (
        <div role="alert" className="portal-card rounded-2xl p-4 sm:p-6">
          <div className="flex items-start gap-3">
            <span className="text-(--portal-standard-danger-text) text-xl">⚠️</span>
            <div className="flex-1">
              <h3 className="font-semibold mb-1">Could not load entitlement data</h3>
              <p className="text-sm whitespace-pre-wrap">{state.error}</p>
            </div>
          </div>
        </div>
      )}

      {/* Results */}
      {state.loaded && (
        <div className="portal-card rounded-2xl border border-white/10">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 px-4 sm:px-6 py-4 border-b border-(--portal-standard-border) dark:border-white/10">
            <div>
              <h2 className="text-base font-semibold text-(--portal-standard-text)">{activeDef.label}</h2>
              <p role="status" className="text-sm text-(--portal-standard-muted) mt-0.5">
                {state.rows.length} row{state.rows.length !== 1 ? 's' : ''} loaded
                {state.odataCount !== null ? ` (API item count: ${state.odataCount.toLocaleString()})` : ''}
              </p>
              {state.error && <p className="text-sm">Last loaded results; the latest request failed.</p>}
              {(state.continuationToken || state.nextPage) && <p className="text-sm">Partial results. Load more to retrieve the next page.</p>}
              {state.pagingUnsupported && <p role="status" className="text-sm">
                Partial results: the service did not supply a supported continuation link. Narrow the date range or use the{' '}
                <a href="https://admin.powerplatform.microsoft.com/" target="_blank" rel="noopener noreferrer" className="underline">
                  Power Platform admin center
                </a>.
              </p>}
            </div>
            {(state.continuationToken || state.nextPage) && (
              <button
                type="button"
                onClick={() => runQuery(activeTab, true)}
                disabled={state.loading}
                className="portal-btn portal-btn-secondary portal-btn-sm"
              >
                {state.loading ? <ArrowPathIcon className="h-4 w-4 animate-spin" /> : null}
                Load more
              </button>
            )}
          </div>

          {state.rows.length === 0 ? (
            <div className="px-6 py-12 text-center text-(--portal-standard-muted)">
              No data returned for this entitlement, date range, and scope.
            </div>
          ) : (
            <DataTable
              caption={activeDef.label}
              columns={resultColumns}
              rows={state.rows}
              getRowKey={(_, idx) => String(idx)}
            />
          )}
        </div>
      )}

      {/* Info panel when not yet queried */}
      {!state.loaded && !state.loading && !state.error && (
        <div className="portal-card rounded-2xl p-4 sm:p-6">
          <div className="flex items-start gap-3">
            <MagnifyingGlassIcon aria-hidden="true" className="h-6 w-6 text-(--portal-standard-info-text) flex-shrink-0 mt-0.5" />
            <div>
              <h3 className="font-semibold mb-1">About entitlement insight</h3>
              <p className="text-sm">
                These reports use the Power Platform Licensing &quot;Entitlement Insight&quot; API
                to show user consumption for an entitlement the tenant is licensed for —
                not just Copilot Credits (<code>MCSMessages</code>). Pick a tab above, fill in the required
                fields, and run the query.
              </p>
              <p className="text-sm mt-2">
                <strong>Required role:</strong> Power Platform Administrator or System Administrator.
              </p>
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  )
}
