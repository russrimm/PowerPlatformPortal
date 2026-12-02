'use client'

import {
  CheckCircleIcon,
  ClipboardDocumentListIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import PageHeader from '@/app/components/PageHeader'
import { AccessStateNotice } from '@/components/ui/access-state'
import { DataTable, type DataTableColumn, type DataTableState } from '@/components/ui/data-table'
import { useConfirm } from '@/components/ui/use-confirm'
import { resolveAccessState } from '@/lib/accessState'
import {
  ADMIN_ACTIVITY_RESULTS,
  MAX_INCIDENT_LOOKBACK_HOURS,
  resolveActivityWindow,
  summarizeAdminActivity,
  type AdminActivityEntry,
  type AdminActivityRange,
  type AdminActivityResult,
  type FreezeWindowState,
} from '@/lib/adminActivity'
import { readFailureBody } from '@/lib/readFailureBody'
import { formatAbsoluteDateTime } from '@/lib/time'

interface Filters {
  range: AdminActivityRange
  customStart: string
  customEnd: string
  incidentTime: string
  lookbackHours: string
  actor: string
  result: '' | AdminActivityResult
  targetId: string
}

interface FreezeWindow {
  id: string
  name: string
  start: string
  end: string
  reason?: string
  createdBy?: string
  state: FreezeWindowState
}

interface ActivityResponse {
  entries: AdminActivityEntry[]
  continuationToken: string | null
  stale: boolean
  window: { start: string; end: string }
}

interface RequestFailure {
  message: string
  status: number
  code?: string
  /** The server's flags and codes, kept so the page can say why instead of guessing from the status. */
  body?: Record<string, unknown>
}

const DEFAULT_FILTERS: Filters = {
  range: '7d',
  customStart: '',
  customEnd: '',
  incidentTime: '',
  lookbackHours: '24',
  actor: '',
  result: '',
  targetId: '',
}

const RANGE_LABELS: Record<AdminActivityRange, string> = {
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  custom: 'Custom range',
  incident: 'Before an incident',
}

const RESULT_LABELS: Record<string, string> = {
  success: 'Succeeded',
  failure: 'Failed',
  requested: 'Requested',
  accepted: 'Accepted',
  unknown: 'Unknown',
}

const RESULT_STYLES: Record<string, string> = {
  success: 'border-(--portal-standard-success-text)/60 bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text)',
  failure: 'border-(--portal-standard-danger-text)/60 bg-(--portal-standard-danger-text)/15 text-(--portal-standard-danger-text)',
}

const FREEZE_STATE_STYLES: Record<FreezeWindowState, string> = {
  active: 'border-(--portal-standard-warning-text)/60 bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text)',
  upcoming: 'border-(--portal-standard-info-text)/60 bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text)',
  past: 'border-(--portal-standard-border)/40 bg-slate-500/15 text-(--portal-standard-text)',
}

const FREEZE_STATE_LABELS: Record<FreezeWindowState, string> = {
  active: 'Active now',
  upcoming: 'Upcoming',
  past: 'Ended',
}

const PILL = 'portal-pill inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium'
const SELECT_CLASS =
  'mt-1 w-full rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text)'
const INPUT_CLASS = 'portal-input portal-standard-input mt-1 w-full rounded-lg px-3 py-2 text-sm'

function toLocalInput(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function localInputToIso(value: string): string | undefined {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

async function readFailure(response: Response): Promise<RequestFailure> {
  const body = await readFailureBody(response)
  const message = typeof body.error === 'string' && body.error ? body.error : `Request failed with HTTP ${response.status}`
  return { message, status: response.status, code: typeof body.code === 'string' ? body.code : undefined, body }
}

function buildQuery(filters: Filters): { params: URLSearchParams } | { error: string } {
  const start = localInputToIso(filters.customStart)
  const end = localInputToIso(filters.customEnd)
  const incidentTime = localInputToIso(filters.incidentTime)
  const lookbackHours = Number(filters.lookbackHours)
  const window = resolveActivityWindow({ range: filters.range, start, end, incidentTime, lookbackHours })
  if (!window.ok) return { error: window.error }

  const params = new URLSearchParams({ range: filters.range })
  if (filters.range === 'custom') {
    params.set('start', window.start)
    params.set('end', window.end)
  }
  if (filters.range === 'incident' && incidentTime) {
    params.set('incidentTime', incidentTime)
    params.set('lookbackHours', String(lookbackHours))
  }
  if (filters.actor.trim()) params.set('actor', filters.actor.trim())
  if (filters.result) params.set('result', filters.result)
  if (filters.targetId.trim()) params.set('targetId', filters.targetId.trim())
  return { params }
}

function ResultPill({ result }: { result: string }) {
  return (
    <span
      className={`${PILL} ${RESULT_STYLES[result] ?? 'border-(--portal-standard-border)/40 bg-slate-500/15 text-(--portal-standard-text)'}`}
    >
      {RESULT_LABELS[result] ?? result}
    </span>
  )
}

function Detail({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null
  return (
    <div className="min-w-0">
      <dt className="portal-standard-eyebrow text-xs">{label}</dt>
      <dd className="break-words text-sm">{value}</dd>
    </div>
  )
}

function EntryDetails({ entry }: { entry: AdminActivityEntry }) {
  const extra = Object.entries(entry.details)
  return (
    <div className="space-y-3 p-3">
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Detail label="Record ID" value={entry.id} />
        <Detail label="Request" value={entry.method && entry.path ? `${entry.method} ${entry.path}` : entry.path} />
        <Detail label="Source IP" value={entry.ip} />
        <Detail label="User agent" value={entry.userAgent} />
        <Detail label="Target type" value={entry.targetType} />
        <Detail label="Target ID" value={entry.targetId} />
        {entry.freezeOverride && (
          <Detail
            label="Change freeze windows"
            value={entry.freezeWindowIds.length ? entry.freezeWindowIds.join(', ') : 'Active window'}
          />
        )}
        {extra.map(([key, value]) => (
          <Detail key={key} label={key} value={String(value)} />
        ))}
      </dl>
    </div>
  )
}

const columns: DataTableColumn<AdminActivityEntry>[] = [
  {
    key: 'time',
    header: 'Time',
    cell: (entry) => <span className="whitespace-nowrap">{formatAbsoluteDateTime(entry.occurredAt)}</span>,
    exportValue: (entry) => entry.occurredAt,
    sortable: true,
    sortValue: (entry) => Date.parse(entry.occurredAt),
  },
  {
    key: 'actor',
    header: 'Actor',
    cell: (entry) => <span className="break-words">{entry.actor ?? '—'}</span>,
    exportValue: (entry) => entry.actor ?? '',
    sortable: true,
    sortValue: (entry) => entry.actor?.toLowerCase() ?? '',
  },
  {
    key: 'operation',
    header: 'Action',
    rowHeader: true,
    cell: (entry) => <code className="break-words text-xs">{entry.operation}</code>,
    exportValue: (entry) => entry.operation,
    sortable: true,
    sortValue: (entry) => entry.operation.toLowerCase(),
  },
  {
    key: 'target',
    header: 'Target',
    cell: (entry) => (
      <span className="break-words">
        {entry.targetType && <span className="portal-standard-muted block text-xs">{entry.targetType}</span>}
        {entry.targetId ?? '—'}
      </span>
    ),
    exportValue: (entry) => [entry.targetType, entry.targetId].filter(Boolean).join(' '),
  },
  {
    key: 'service',
    header: 'Service',
    cell: (entry) => entry.service ?? '—',
    exportValue: (entry) => entry.service ?? '',
    sortable: true,
    sortValue: (entry) => entry.service?.toLowerCase() ?? '',
  },
  {
    key: 'result',
    header: 'Result',
    cell: (entry) => <ResultPill result={entry.result} />,
    exportValue: (entry) => RESULT_LABELS[entry.result] ?? entry.result,
    sortable: true,
    sortValue: (entry) => entry.result,
  },
  {
    key: 'freeze',
    header: 'Change freeze',
    cell: (entry) =>
      entry.freezeOverride ? (
        <span className={`${PILL} ${FREEZE_STATE_STYLES.active}`}>Override</span>
      ) : (
        <span className="portal-standard-muted">—</span>
      ),
    exportValue: (entry) => (entry.freezeOverride ? 'override' : ''),
  },
]

function activitySearchValue(entry: AdminActivityEntry): string {
  return [
    entry.actor,
    entry.operation,
    entry.service,
    entry.targetType,
    entry.targetId,
    entry.result,
    entry.path,
    entry.freezeOverride ? 'freeze override' : '',
  ]
    .filter(Boolean)
    .join(' ')
}

export default function AdminActivityClient() {
  const confirm = useConfirm()
  const [form, setForm] = useState<Filters>(DEFAULT_FILTERS)
  const [applied, setApplied] = useState<Filters>(DEFAULT_FILTERS)
  const [entries, setEntries] = useState<AdminActivityEntry[]>([])
  const [continuationToken, setContinuationToken] = useState<string | null>(null)
  const [pinnedWindow, setPinnedWindow] = useState<{ start: string; end: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failure, setFailure] = useState<RequestFailure | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)

  const [windows, setWindows] = useState<FreezeWindow[]>([])
  const [persistent, setPersistent] = useState(true)
  const [windowsFailure, setWindowsFailure] = useState<RequestFailure | null>(null)
  const [windowForm, setWindowForm] = useState({ name: '', start: '', end: '', reason: '' })
  const [savingWindow, setSavingWindow] = useState(false)
  const [windowStatus, setWindowStatus] = useState<string | null>(null)
  const [windowError, setWindowError] = useState<string | null>(null)
  const requestId = useRef(0)

  const loadActivity = useCallback(async (filters: Filters) => {
    const query = buildQuery(filters)
    if ('error' in query) {
      setFormError(query.error)
      return
    }
    setFormError(null)
    const current = ++requestId.current
    setLoading(true)
    setFailure(null)
    try {
      const response = await fetch(`/api/power-platform/admin-activity?${query.params}`, { cache: 'no-store' })
      if (!response.ok) throw await readFailure(response)
      const data = (await response.json()) as ActivityResponse
      if (current !== requestId.current) return
      setEntries(data.entries)
      setContinuationToken(data.continuationToken)
      setPinnedWindow(data.window)
      setStale(data.stale)
      setUpdatedAt(new Date().toISOString())
    } catch (error) {
      if (current !== requestId.current) return
      setEntries([])
      setContinuationToken(null)
      setFailure(
        typeof error === 'object' && error !== null && 'status' in error
          ? (error as RequestFailure)
          : { message: 'Unable to load admin activity.', status: 0 },
      )
    } finally {
      if (current === requestId.current) setLoading(false)
    }
  }, [])

  const loadMore = useCallback(async () => {
    if (!continuationToken || !pinnedWindow) return
    const query = buildQuery(applied)
    if ('error' in query) return
    // Later pages must reuse the first page's window, because a continuation
    // token is only valid for the exact query that produced it.
    query.params.set('range', 'custom')
    query.params.set('start', pinnedWindow.start)
    query.params.set('end', pinnedWindow.end)
    query.params.delete('incidentTime')
    query.params.delete('lookbackHours')
    query.params.set('continuationToken', continuationToken)

    const current = requestId.current
    setLoadingMore(true)
    setFailure(null)
    try {
      const response = await fetch(`/api/power-platform/admin-activity?${query.params}`, { cache: 'no-store' })
      if (!response.ok) throw await readFailure(response)
      const data = (await response.json()) as ActivityResponse
      if (current !== requestId.current) return
      setEntries((existing) => {
        const seen = new Set(existing.map((entry) => entry.id))
        return [...existing, ...data.entries.filter((entry) => !seen.has(entry.id))]
      })
      setContinuationToken(data.continuationToken)
    } catch (error) {
      if (current !== requestId.current) return
      setFailure(
        typeof error === 'object' && error !== null && 'status' in error
          ? (error as RequestFailure)
          : { message: 'Unable to load more activity.', status: 0 },
      )
    } finally {
      setLoadingMore(false)
    }
  }, [applied, continuationToken, pinnedWindow])

  const loadWindows = useCallback(async () => {
    setWindowsFailure(null)
    try {
      const response = await fetch('/api/power-platform/admin-activity/freeze-windows', { cache: 'no-store' })
      if (!response.ok) throw await readFailure(response)
      const data = (await response.json()) as { windows: FreezeWindow[]; persistent: boolean }
      setWindows(data.windows)
      setPersistent(data.persistent)
    } catch (error) {
      setWindows([])
      setWindowsFailure(
        typeof error === 'object' && error !== null && 'status' in error
          ? (error as RequestFailure)
          : { message: 'Unable to load change freeze windows.', status: 0 },
      )
    }
  }, [])

  useEffect(() => {
    void loadActivity(DEFAULT_FILTERS)
    void loadWindows()
  }, [loadActivity, loadWindows])

  const applyFilters = useCallback(
    (next: Filters) => {
      setForm(next)
      setApplied(next)
      void loadActivity(next)
    },
    [loadActivity],
  )

  const declareWindow = useCallback(async () => {
    const start = localInputToIso(windowForm.start)
    const end = localInputToIso(windowForm.end)
    if (!windowForm.name.trim() || !start || !end || Date.parse(start) >= Date.parse(end)) {
      setWindowError('Enter a name and a start and end time, with the end after the start.')
      return
    }
    setSavingWindow(true)
    setWindowError(null)
    setWindowStatus(null)
    try {
      const response = await fetch('/api/power-platform/admin-activity/freeze-windows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: windowForm.name.trim(),
          start,
          end,
          ...(windowForm.reason.trim() ? { reason: windowForm.reason.trim() } : {}),
        }),
      })
      if (!response.ok) throw await readFailure(response)
      setWindowForm({ name: '', start: '', end: '', reason: '' })
      setWindowStatus('Change freeze window declared.')
      await loadWindows()
    } catch (error) {
      setWindowError(
        typeof error === 'object' && error !== null && 'message' in error
          ? String((error as RequestFailure).message)
          : 'Unable to declare the change freeze window.',
      )
    } finally {
      setSavingWindow(false)
    }
  }, [loadWindows, windowForm])

  const removeWindow = useCallback(
    async (freeze: FreezeWindow) => {
      const confirmed = await confirm({
        title: `Remove "${freeze.name}"?`,
        description:
          'Actions taken in this period will no longer be flagged as change freeze overrides. Activity already recorded keeps its flag.',
        confirmText: 'Remove window',
        destructive: true,
      })
      if (!confirmed) return
      setWindowError(null)
      setWindowStatus(null)
      try {
        const response = await fetch(
          `/api/power-platform/admin-activity/freeze-windows?id=${encodeURIComponent(freeze.id)}`,
          { method: 'DELETE' },
        )
        if (!response.ok) throw await readFailure(response)
        setWindowStatus('Change freeze window removed.')
        await loadWindows()
      } catch (error) {
        setWindowError(
          typeof error === 'object' && error !== null && 'message' in error
            ? String((error as RequestFailure).message)
            : 'Unable to remove the change freeze window.',
        )
      }
    },
    [confirm, loadWindows],
  )

  const viewWindowActivity = useCallback(
    (freeze: FreezeWindow) =>
      applyFilters({
        ...DEFAULT_FILTERS,
        range: 'custom',
        customStart: toLocalInput(freeze.start),
        customEnd: toLocalInput(freeze.end),
      }),
    [applyFilters],
  )

  const summary = useMemo(() => summarizeAdminActivity(entries), [entries])
  // Decided by the server's own flags and codes (see `resolveAccessState`); never guessed from a status alone.
  const access = useMemo(
    () => (failure ? resolveAccessState({ status: failure.status, body: failure.body }, { subject: 'admin activity', canRetry: true }) : null),
    [failure],
  )
  const windowsAccess = useMemo(
    () => (windowsFailure ? resolveAccessState({ status: windowsFailure.status, body: windowsFailure.body }, { subject: 'change freeze windows' }) : null),
    [windowsFailure],
  )
  const tableState: DataTableState = loading
    ? 'loading'
    : access?.cause === 'portal_permission'
      ? 'denied'
      : failure && entries.length === 0
        ? 'error'
        : entries.length === 0
          ? 'empty'
          : 'ready'

  return (
    <div className="portal-surface min-w-0 p-4 md:p-6">
      <div className="mx-auto max-w-[1920px] space-y-6">
        <PageHeader
          eyebrow="Power Platform"
          title="Admin activity"
          description="See who changed what in this portal, investigate what changed before an incident, and mark periods when changes should be avoided."
          icon={ClipboardDocumentListIcon}
          accent="teal"
          className="mb-0"
          updatedAt={updatedAt}
          stale={stale || Boolean(failure && entries.length > 0)}
          onRefresh={() => {
            void loadActivity(applied)
            void loadWindows()
          }}
          refreshing={loading}
        />

        {failure && access && (
          <AccessStateNotice state={access} onRetry={() => void loadActivity(applied)} />
        )}

        {failure && !access && (
          <div
            role="alert"
            className="portal-standard-status portal-standard-status-danger flex items-start gap-2 rounded-lg p-3 text-sm"
          >
            <ExclamationTriangleIcon className="portal-standard-status-icon h-5 w-5 flex-shrink-0" aria-hidden="true" />
            <span>{failure.message}</span>
          </div>
        )}

        {stale && (
          <p className="portal-standard-muted flex items-center gap-2 text-xs">
            <InformationCircleIcon className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
            Storage is throttling requests, so this is the most recent saved result.
          </p>
        )}

        {/* Filters ------------------------------------------------------- */}
        <form
          className="portal-card space-y-4 rounded-xl p-5"
          aria-labelledby="activity-filters-heading"
          onSubmit={(event) => {
            event.preventDefault()
            applyFilters(form)
          }}
        >
          <h2 id="activity-filters-heading" className="portal-section-title text-lg font-semibold">
            Filters
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="activity-range" className="portal-standard-eyebrow text-xs">
                Time range
              </label>
              <select
                id="activity-range"
                value={form.range}
                onChange={(event) => setForm({ ...form, range: event.target.value as AdminActivityRange })}
                className={SELECT_CLASS}
              >
                {(Object.keys(RANGE_LABELS) as AdminActivityRange[]).map((range) => (
                  <option key={range} value={range}>
                    {RANGE_LABELS[range]}
                  </option>
                ))}
              </select>
            </div>

            {form.range === 'custom' && (
              <>
                <div>
                  <label htmlFor="activity-start" className="portal-standard-eyebrow text-xs">
                    From
                  </label>
                  <input
                    id="activity-start"
                    type="datetime-local"
                    value={form.customStart}
                    onChange={(event) => setForm({ ...form, customStart: event.target.value })}
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label htmlFor="activity-end" className="portal-standard-eyebrow text-xs">
                    To
                  </label>
                  <input
                    id="activity-end"
                    type="datetime-local"
                    value={form.customEnd}
                    onChange={(event) => setForm({ ...form, customEnd: event.target.value })}
                    className={INPUT_CLASS}
                  />
                </div>
              </>
            )}

            {form.range === 'incident' && (
              <>
                <div>
                  <label htmlFor="activity-incident" className="portal-standard-eyebrow text-xs">
                    Incident started
                  </label>
                  <input
                    id="activity-incident"
                    type="datetime-local"
                    value={form.incidentTime}
                    onChange={(event) => setForm({ ...form, incidentTime: event.target.value })}
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label htmlFor="activity-lookback" className="portal-standard-eyebrow text-xs">
                    Look back (hours)
                  </label>
                  <input
                    id="activity-lookback"
                    type="number"
                    min={1}
                    max={MAX_INCIDENT_LOOKBACK_HOURS}
                    value={form.lookbackHours}
                    onChange={(event) => setForm({ ...form, lookbackHours: event.target.value })}
                    className={INPUT_CLASS}
                  />
                </div>
              </>
            )}

            <div>
              <label htmlFor="activity-actor" className="portal-standard-eyebrow text-xs">
                Actor (exact email)
              </label>
              <input
                id="activity-actor"
                type="text"
                value={form.actor}
                onChange={(event) => setForm({ ...form, actor: event.target.value })}
                maxLength={320}
                placeholder="admin@contoso.com"
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="activity-result" className="portal-standard-eyebrow text-xs">
                Result
              </label>
              <select
                id="activity-result"
                value={form.result}
                onChange={(event) => setForm({ ...form, result: event.target.value as Filters['result'] })}
                className={SELECT_CLASS}
              >
                <option value="">Any result</option>
                {ADMIN_ACTIVITY_RESULTS.map((result) => (
                  <option key={result} value={result}>
                    {RESULT_LABELS[result]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="activity-target" className="portal-standard-eyebrow text-xs">
                Target ID
              </label>
              <input
                id="activity-target"
                type="text"
                value={form.targetId}
                onChange={(event) => setForm({ ...form, targetId: event.target.value })}
                maxLength={500}
                placeholder="Environment, policy, or record ID"
                className={INPUT_CLASS}
              />
            </div>
          </div>

          {form.range === 'incident' && (
            <p className="portal-standard-muted text-xs">
              Shows portal changes in the hours leading up to the incident, to help find what may have caused it.
            </p>
          )}
          {formError && (
            <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
              {formError}
            </p>
          )}

          <div className="flex flex-wrap gap-3">
            <button type="submit" disabled={loading} className="portal-btn portal-btn-primary portal-btn-sm">
              Apply filters
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => applyFilters(DEFAULT_FILTERS)}
              className="portal-btn portal-btn-secondary portal-btn-sm"
            >
              Reset
            </button>
          </div>
        </form>

        {/* Summary -------------------------------------------------------- */}
        <section aria-labelledby="activity-summary-heading">
          <h2 id="activity-summary-heading" className="sr-only">
            Activity summary
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="portal-tile rounded-xl p-4">
              <p className="portal-standard-eyebrow text-xs">Actions loaded</p>
              <p className="mt-1 text-2xl font-semibold">{summary.total.toLocaleString()}</p>
              <p className="portal-standard-muted mt-1 text-xs">
                {continuationToken ? 'More are available below.' : 'All matching actions.'}
              </p>
            </div>
            <div className="portal-tile rounded-xl p-4">
              <p className="portal-standard-eyebrow text-xs">Failed</p>
              <p className="mt-1 text-2xl font-semibold">{summary.failures.toLocaleString()}</p>
              <p className="portal-standard-muted mt-1 text-xs">Attempts that did not complete.</p>
            </div>
            <div className="portal-tile rounded-xl p-4">
              <p className="portal-standard-eyebrow text-xs">During a change freeze</p>
              <p className="mt-1 text-2xl font-semibold">{summary.freezeOverrides.toLocaleString()}</p>
              <p className="portal-standard-muted mt-1 text-xs">Actions flagged as overrides.</p>
            </div>
            <div className="portal-tile rounded-xl p-4">
              <p className="portal-standard-eyebrow text-xs">Distinct actors</p>
              <p className="mt-1 text-2xl font-semibold">{summary.actors.toLocaleString()}</p>
              <p className="portal-standard-muted mt-1 text-xs">{summary.operations.toLocaleString()} kinds of action.</p>
            </div>
          </div>
        </section>

        {/* Activity table ---------------------------------------------------- */}
        <section aria-labelledby="activity-table-heading" className="space-y-3">
          <h2 id="activity-table-heading" className="portal-section-title text-lg font-semibold">
            Activity
          </h2>
          <DataTable
            caption="admin activity"
            columns={columns}
            rows={entries}
            getRowKey={(entry) => entry.id}
            state={tableState}
            deniedMessage={access?.compactNote}
            errorMessage={access ? access.compactNote : failure?.message}
            onRetry={() => void loadActivity(applied)}
            emptyMessage="No portal actions match these filters. Actions are recorded as people make changes in this portal."
            defaultSort={{ key: 'time', direction: 'desc' }}
            search={{ label: 'Search loaded activity', searchValue: activitySearchValue }}
            exportFileName="admin-activity"
            truncation={{
              complete: !continuationToken,
              shownCount: entries.length,
              noun: 'actions',
              action: 'Use Load more to continue.',
            }}
            expandable={{
              renderExpandedRow: (entry) => <EntryDetails entry={entry} />,
              rowLabel: (entry) => entry.operation,
            }}
          />
          {continuationToken && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loadingMore || loading}
                className="portal-btn portal-btn-secondary portal-btn-sm"
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </section>

        {/* Change freeze ------------------------------------------------------- */}
        <section className="portal-card space-y-4 rounded-xl p-5" aria-labelledby="freeze-heading">
          <div>
            <h2 id="freeze-heading" className="portal-section-title text-lg font-semibold">
              Change freeze windows
            </h2>
            <p className="portal-standard-muted mt-1 text-sm">
              Declare periods when changes should be avoided. Windows do not block anyone: an action taken during one
              is flagged as an override in the activity above.
            </p>
          </div>

          {!persistent && (
            <p role="status" className="flex items-start gap-2 text-sm">
              <InformationCircleIcon className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
              Cosmos DB is not configured, so windows are kept in memory and are lost when the portal restarts.
            </p>
          )}
          {windowsFailure && (windowsAccess
            ? (
              <AccessStateNotice
                state={windowsAccess}
                variant={access && access.cause === windowsAccess.cause ? 'compact' : 'panel'}
                headingLevel={3}
              />
            )
            : (
              <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
                {windowsFailure.message}
              </p>
            ))}
          {windowStatus && (
            <p role="status" className="flex items-center gap-2 text-sm text-(--portal-standard-success-text)">
              <CheckCircleIcon className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
              {windowStatus}
            </p>
          )}
          {windowError && (
            <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
              {windowError}
            </p>
          )}

          {windows.length > 0 ? (
            <ul className="divide-y divide-(--portal-standard-border)/40">
              {windows.map((freeze) => (
                <li key={freeze.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      <span className="break-words">{freeze.name}</span>
                      <span className={`${PILL} ${FREEZE_STATE_STYLES[freeze.state]}`}>
                        {FREEZE_STATE_LABELS[freeze.state]}
                      </span>
                    </p>
                    <p className="portal-standard-muted text-sm">
                      {formatAbsoluteDateTime(freeze.start)} to {formatAbsoluteDateTime(freeze.end)}
                    </p>
                    {freeze.reason && <p className="mt-1 break-words text-sm">{freeze.reason}</p>}
                    {freeze.createdBy && (
                      <p className="portal-standard-muted mt-1 break-words text-xs">Declared by {freeze.createdBy}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => viewWindowActivity(freeze)}
                      className="portal-btn portal-btn-secondary portal-btn-sm"
                    >
                      View activity
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeWindow(freeze)}
                      className="portal-btn portal-btn-secondary portal-btn-sm"
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            !windowsFailure && <p className="portal-standard-muted text-sm">No change freeze windows are declared.</p>
          )}

          <form
            className="grid gap-4 border-t border-(--portal-standard-border)/40 pt-4 sm:grid-cols-2 lg:grid-cols-4"
            aria-label="Declare a change freeze window"
            onSubmit={(event) => {
              event.preventDefault()
              void declareWindow()
            }}
          >
            <div>
              <label htmlFor="freeze-name" className="portal-standard-eyebrow text-xs">
                Name
              </label>
              <input
                id="freeze-name"
                type="text"
                value={windowForm.name}
                onChange={(event) => setWindowForm({ ...windowForm, name: event.target.value })}
                maxLength={120}
                placeholder="Quarter-end freeze"
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="freeze-start" className="portal-standard-eyebrow text-xs">
                Starts
              </label>
              <input
                id="freeze-start"
                type="datetime-local"
                value={windowForm.start}
                onChange={(event) => setWindowForm({ ...windowForm, start: event.target.value })}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="freeze-end" className="portal-standard-eyebrow text-xs">
                Ends
              </label>
              <input
                id="freeze-end"
                type="datetime-local"
                value={windowForm.end}
                onChange={(event) => setWindowForm({ ...windowForm, end: event.target.value })}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="freeze-reason" className="portal-standard-eyebrow text-xs">
                Reason (optional)
              </label>
              <input
                id="freeze-reason"
                type="text"
                value={windowForm.reason}
                onChange={(event) => setWindowForm({ ...windowForm, reason: event.target.value })}
                maxLength={500}
                className={INPUT_CLASS}
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <button type="submit" disabled={savingWindow} className="portal-btn portal-btn-primary portal-btn-sm">
                {savingWindow ? 'Declaring…' : 'Declare window'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  )
}
