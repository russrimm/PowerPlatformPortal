'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { walkCursorPages } from '@/lib/cursorPaging'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

type AuditLogQueryResponse = {
  id?: string
  status?: string
  value?: AuditLogQueryResponse
}

type AuditLogRecord = {
  id?: string
  createdDateTime?: string
  activityDateTime?: string
  operation?: string
  service?: string
  jsonPropertiesCollection?: string
  JsonPropertiesCollection?: string
  propertyCollection?: Array<{ Name?: string; Value?: string }>
  PropertyCollection?: Array<{ Name?: string; Value?: string }>
  auditData?: Record<string, unknown>
  [key: string]: unknown
}

function getRecordDateTime(record: AuditLogRecord): string {
  return record.activityDateTime || record.createdDateTime || ''
}

type AuditLogRecordsResponse = {
  value?: AuditLogRecord[]
  '@odata.nextLink'?: string
}

const RECORD_TYPE_FILTERS = ['powerAppsApp', 'powerAppsResource', 'powerPlatformServiceActivity']
const ACTIVITY_FILTERS = [
  'LaunchPowerApp',
  'LaunchPowerApps',
  'PowerAppLaunch',
  'PowerAppsAppLaunch',
  'AppDlpEvaluationResultChange',
  'PublishPowerApp',
  'ApiEndpointCallEvent'
]
const PAGE_SIZE = 200
const MAX_PAGES = 20
const DETAIL_PAGE_SIZE = 100
const RECORDS_FAILED_MESSAGE =
  'Some audit records could not be loaded, so the counts below may be incomplete.'
const DAYS_COUNT = 30
const ACTIVITY_COLORS = ['#2563eb', '#16a34a', '#f97316', '#db2777', '#7c3aed', '#0ea5e9']

function unwrapQueryResponse(input: unknown): AuditLogQueryResponse {
  if (!input || typeof input !== 'object') return {}
  const maybe = input as AuditLogQueryResponse
  if (maybe.value && typeof maybe.value === 'object') return maybe.value as AuditLogQueryResponse
  return maybe
}

function parseJsonProperties(record: AuditLogRecord): Record<string, string> {
  // Graph puts workload-specific data inside auditData; fall back to top-level fields
  const auditData = record.auditData && typeof record.auditData === 'object' ? record.auditData : {}
  const jsonString =
    (auditData as Record<string, unknown>).jsonPropertiesCollection as string ||
    record.jsonPropertiesCollection ||
    record.JsonPropertiesCollection
  if (typeof jsonString !== 'string' || jsonString.trim().length === 0) return {}
  try {
    const parsed = JSON.parse(jsonString) as Record<string, string>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function getPropertyCollectionValue(record: AuditLogRecord, key: string): string | null {
  const auditData = record.auditData && typeof record.auditData === 'object' ? record.auditData as Record<string, unknown> : {}
  const collection =
    (auditData.propertyCollection as Array<{ Name?: string; Value?: string }> | undefined) ||
    (auditData.PropertyCollection as Array<{ Name?: string; Value?: string }> | undefined) ||
    record.propertyCollection ||
    record.PropertyCollection
  if (!Array.isArray(collection)) return null
  const match = collection.find((item) => item?.Name === key)
  if (!match || typeof match.Value !== 'string') return null
  return match.Value
}

function getAppDisplayName(record: AuditLogRecord): string {
  const jsonProps = parseJsonProperties(record)
  const jsonName = jsonProps['powerplatform.analytics.resource.power_app.display_name']
  if (jsonName) return jsonName

  const collectionName = getPropertyCollectionValue(
    record,
    'powerplatform.analytics.resource.power_app.display_name'
  )
  if (collectionName) return collectionName

  return 'Unknown App'
}

function getOperation(record: AuditLogRecord): string {
  const operation = record.operation
  if (typeof operation === 'string') return operation
  const jsonProps = parseJsonProperties(record)
  const activityName = jsonProps['powerplatform.analytics.activity.name']
  return activityName || ''
}

function isLaunchActivity(activity: string): boolean {
  const normalized = activity.toLowerCase()
  if (!normalized) return false
  if (normalized.includes('launch') && normalized.includes('powerapp')) return true
  return ACTIVITY_FILTERS.some((item) => item.toLowerCase() === normalized)
}

function getUserPrincipalName(record: AuditLogRecord): string {
  const jsonProps = parseJsonProperties(record)
  const jsonValue = jsonProps['enduser.principal_name']
  if (jsonValue) return jsonValue

  const collectionValue = getPropertyCollectionValue(record, 'enduser.principal_name')
  if (collectionValue) return collectionValue

  const fallback = record.userPrincipalName
  return typeof fallback === 'string' ? fallback : 'Unknown'
}

function getEnvironmentName(record: AuditLogRecord): string {
  const jsonProps = parseJsonProperties(record)
  const jsonValue = jsonProps['powerplatform.analytics.resource.environment.name']
  if (jsonValue) return jsonValue

  const collectionValue = getPropertyCollectionValue(record, 'powerplatform.analytics.resource.environment.name')
  return collectionValue || 'Unknown'
}

function getCorrelationId(record: AuditLogRecord): string {
  const jsonProps = parseJsonProperties(record)
  const jsonValue = jsonProps['powerplatform.analytics.correlation.id']
  if (jsonValue) return jsonValue

  const collectionValue = getPropertyCollectionValue(record, 'powerplatform.analytics.correlation.id')
  return collectionValue || '-'
}

function getEndUserIp(record: AuditLogRecord): string {
  const jsonProps = parseJsonProperties(record)
  const jsonValue = jsonProps['enduser.ip_address']
  if (jsonValue) return jsonValue

  const collectionValue = getPropertyCollectionValue(record, 'enduser.ip_address')
  if (collectionValue) return collectionValue

  const fallback = record.clientIP || record.clientIp
  return typeof fallback === 'string' ? fallback : '-'
}

function getSuccess(record: AuditLogRecord): string {
  const jsonProps = parseJsonProperties(record)
  const jsonValue = jsonProps['powerplatform.analytics.operation.is_successful']
  if (typeof jsonValue === 'string') return jsonValue.toLowerCase() === 'true' ? 'Success' : 'Failure'

  const collectionValue = getPropertyCollectionValue(record, 'powerplatform.analytics.operation.is_successful')
  if (typeof collectionValue === 'string') return collectionValue.toLowerCase() === 'true' ? 'Success' : 'Failure'

  const fallback = record.resultStatus || record.result
  if (typeof fallback === 'string') return fallback

  return 'Unknown'
}

interface DetailRow {
  id: string
  createdDateTime: string
  activity: string
  appDisplayName: string
  success: string
  endUserIp: string
  userPrincipalName: string
  environmentName: string
  correlationId: string
}

function successBadgeClass(success: string): string {
  const normalized = success.toLowerCase()
  if (normalized.includes('success')) return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  if (normalized.includes('fail')) return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
}

const DETAIL_COLUMNS: DataTableColumn<DetailRow>[] = [
  {
    key: 'created',
    header: 'Created (UTC)',
    className: 'whitespace-nowrap',
    cell: (row) => formatUtcTimestamp(row.createdDateTime),
  },
  { key: 'activity', header: 'Activity', className: 'whitespace-nowrap', cell: (row) => row.activity },
  { key: 'app', header: 'App/Resource', className: 'whitespace-nowrap', cell: (row) => row.appDisplayName },
  {
    key: 'success',
    header: 'Success',
    className: 'whitespace-nowrap',
    cell: (row) => (
      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${successBadgeClass(row.success)}`}>
        {row.success}
      </span>
    ),
  },
  { key: 'ip', header: 'End-user IP', className: 'whitespace-nowrap', cell: (row) => row.endUserIp },
  { key: 'user', header: 'User', className: 'whitespace-nowrap', cell: (row) => row.userPrincipalName },
  { key: 'environment', header: 'Environment', className: 'whitespace-nowrap', cell: (row) => row.environmentName },
  { key: 'correlation', header: 'Correlation ID', className: 'whitespace-nowrap', cell: (row) => row.correlationId },
]

function formatMonthRange(start: Date, end: Date): string {
  const formatter = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' })
  return `${formatter.format(start)} - ${formatter.format(end)}`
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

function errorMessageFrom(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && raw) return raw
  if (raw && typeof raw === 'object') {
    const body = raw as { error?: unknown; message?: unknown }
    const error =
      typeof body.error === 'string'
        ? body.error
        : typeof (body.error as { message?: unknown })?.message === 'string'
          ? ((body.error as { message?: string }).message as string)
          : ''
    const detail = typeof body.message === 'string' ? body.message : ''
    if (error && detail && detail !== error) return `${error}: ${detail}`
    if (error) return error
    if (detail) return detail
  }
  return fallback
}

export default function PowerAppLaunchesClient() {
  const [queryId, setQueryId] = useState<string | null>(null)
  const [queryMode, setQueryMode] = useState<'all' | 'strict' | 'fallback'>('strict')
  const [status, setStatus] = useState<string>('idle')
  const [error, setError] = useState<string>('')
  const [records, setRecords] = useState<AuditLogRecord[]>([])
  const [truncated, setTruncated] = useState<boolean>(false)
  const [detailLimit, setDetailLimit] = useState(DETAIL_PAGE_SIZE)
  const notStartedCountRef = useRef(0)

  const dateRange = useMemo(() => {
    const end = new Date()
    const start = new Date()
    start.setDate(end.getDate() - DAYS_COUNT)
    return { start, end }
  }, [])

  useEffect(() => {
    let cancelled = false

    const createQuery = async () => {
      setStatus('creating')
      setError('')
      setRecords([])
      setTruncated(false)
      setDetailLimit(DETAIL_PAGE_SIZE)
      try {
        const payload = {
          displayName: `Power App Launches ${new Date().toISOString()}`,
          filterStartDateTime: dateRange.start.toISOString(),
          filterEndDateTime: dateRange.end.toISOString(),
          ...(queryMode === 'strict'
            ? { recordTypeFilters: RECORD_TYPE_FILTERS, operationFilters: ACTIVITY_FILTERS }
            : queryMode === 'fallback'
              ? { recordTypeFilters: RECORD_TYPE_FILTERS, keywordFilter: 'PowerApp' }
              : {})
        }
        const res = await fetch('/api/audit-log-queries', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const raw = await readJson(res)
        if (!res.ok) {
          throw new Error(errorMessageFrom(raw, 'Failed to create query'))
        }
        const data = unwrapQueryResponse(raw)
        if (!data?.id) throw new Error('Audit log query ID missing')
        if (cancelled) return
        setQueryId(data.id)
        setStatus(data.status || 'created')
      } catch (e) {
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'Failed to create query')
        setStatus('error')
      }
    }

    createQuery()

    return () => {
      cancelled = true
    }
  }, [dateRange.end, dateRange.start, queryMode])

  useEffect(() => {
    if (!queryId) return
    let cancelled = false
    let pollHandle: NodeJS.Timeout | null = null

    const pollStatus = async () => {
      try {
        const res = await fetch(`/api/audit-log-queries/${encodeURIComponent(queryId)}`)
        const raw = await readJson(res)
        if (!res.ok) {
          throw new Error(errorMessageFrom(raw, 'Failed to read query status'))
        }
        const data = unwrapQueryResponse(raw)
        const nextStatus = data.status || 'running'
        if (cancelled) return
        if (nextStatus === 'notStarted') {
          notStartedCountRef.current += 1
          setStatus('queued')
        } else {
          notStartedCountRef.current = 0
          setStatus(nextStatus)
        }

        if (['failed', 'cancelled'].includes(nextStatus)) {
          if (pollHandle) clearInterval(pollHandle)
          setError(`Query ${nextStatus}`)
          return
        }

        if (nextStatus === 'notStarted' && notStartedCountRef.current >= 3) {
          if (pollHandle) clearInterval(pollHandle)
          setStatus('fetching')
          const fetched = await fetchAllRecords(queryId)
          if (!cancelled) {
            setRecords(fetched.records)
            setTruncated(fetched.truncated || fetched.failed)
            if (fetched.failed) setError(RECORDS_FAILED_MESSAGE)
            setStatus(fetched.failed && fetched.records.length === 0 ? 'error' : 'ready')
          }
          return
        }

        if (['succeeded', 'completed', 'complete'].includes(nextStatus)) {
          if (pollHandle) clearInterval(pollHandle)
          setStatus('fetching')
          const fetched = await fetchAllRecords(queryId)
          if (!cancelled) {
            setRecords(fetched.records)
            setTruncated(fetched.truncated || fetched.failed)
            if (fetched.failed) {
              setError(RECORDS_FAILED_MESSAGE)
              setStatus(fetched.records.length === 0 ? 'error' : 'ready')
              return
            }
            if (fetched.records.length === 0 && queryMode !== 'all') {
              // Retry with broader filter if current mode returned nothing
              setStatus('retrying')
              setQueryId(null)
              setQueryMode(queryMode === 'strict' ? 'fallback' : 'all')
              return
            }
            setStatus('ready')
          }
        }
      } catch (e) {
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'Failed to poll status')
        setStatus('error')
        if (pollHandle) clearInterval(pollHandle)
      }
    }

    pollStatus()
    pollHandle = setInterval(pollStatus, 3500)

    return () => {
      cancelled = true
      if (pollHandle) clearInterval(pollHandle)
    }
  }, [queryId, queryMode])

  const activityRecords = useMemo(() => {
    return records
  }, [records])

  const chartData = useMemo(() => {
    const months: Array<{ key: string; label: string }> = []
    const cursor = new Date(dateRange.start)
    cursor.setDate(1)
    const endMonth = new Date(dateRange.end)
    endMonth.setDate(1)
    // Generate buckets from start month through end month (inclusive)
    while (cursor <= endMonth) {
      const key = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`
      const label = new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit' }).format(cursor)
      months.push({ key, label })
      cursor.setMonth(cursor.getMonth() + 1)
    }

    const activitySet = new Set<string>(ACTIVITY_FILTERS)
    const byMonth: Record<string, Record<string, number>> = {}
    months.forEach((month) => {
      byMonth[month.key] = {}
      ACTIVITY_FILTERS.forEach((activity) => {
        byMonth[month.key][activity] = 0
      })
    })

    for (const record of activityRecords) {
      const created = getRecordDateTime(record)
      if (!created) continue
      const dt = new Date(created)
      if (Number.isNaN(dt.getTime())) continue
      const key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
      const activity = getOperation(record)
      if (!activitySet.has(activity)) continue
      if (!byMonth[key]) continue
      byMonth[key][activity] += 1
    }

    return months.map((month) => ({ month: month.label, ...byMonth[month.key] }))
  }, [activityRecords, dateRange.start, dateRange.end])

  const launchCounts = useMemo(() => {
    const counts = new Map<string, number>()
    const filtered = activityRecords.filter((record) => isLaunchActivity(getOperation(record)))

    for (const record of filtered) {
      const name = getAppDisplayName(record)
      counts.set(name, (counts.get(name) || 0) + 1)
    }

    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
  }, [activityRecords])

  const detailRows = useMemo(() => {
    return activityRecords
      .filter((record) => getRecordDateTime(record))
      .map((record) => ({
        id: record.id || `${getRecordDateTime(record)}-${getOperation(record)}`,
        createdDateTime: getRecordDateTime(record),
        activity: getOperation(record) || 'Unknown',
        appDisplayName: getAppDisplayName(record),
        success: getSuccess(record),
        endUserIp: getEndUserIp(record),
        userPrincipalName: getUserPrincipalName(record),
        environmentName: getEnvironmentName(record),
        correlationId: getCorrelationId(record),
      }))
      .sort((a, b) => b.createdDateTime.localeCompare(a.createdDateTime)) // createdDateTime is already normalized to whichever field was present
  }, [activityRecords])

  const totalLaunches = launchCounts.reduce((sum, item) => sum + item.count, 0)
  const uniqueApps = launchCounts.length

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-4">
          <div className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">Date range</div>
          <div className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">
            {formatMonthRange(dateRange.start, dateRange.end)}
          </div>
        </div>
        <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-4">
          <div className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">Total launches</div>
          <div className="text-2xl font-semibold text-(--portal-standard-text) dark:text-white">
            {totalLaunches.toLocaleString()}
          </div>
        </div>
        <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-4">
          <div className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">Unique apps</div>
          <div className="text-2xl font-semibold text-(--portal-standard-text) dark:text-white">
            {uniqueApps.toLocaleString()}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
              <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">Activity volume by month</h2>
            <p className="text-xs text-(--portal-standard-muted)">
                Counts for all Power Platform audit activities over the last 30 days.
            </p>
          </div>
          <div className="text-xs text-(--portal-standard-muted)">
            Status: <span className="font-semibold text-(--portal-standard-text)">{status}</span>
          </div>
        </div>

        {error && (
          <div className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) px-3 py-2 text-sm mb-4">
            {error}
          </div>
        )}

        {['creating', 'created', 'fetching', 'running', 'queued', 'retrying', 'idle'].includes(status) ? (
          <div role="status" className="h-[320px] flex items-center justify-center text-sm text-(--portal-standard-muted)">
            {status === 'queued' ? 'The audit query is queued. This can take a few minutes…' : 'Loading audit log data…'}
          </div>
        ) : status === 'error' && records.length === 0 ? (
          <div className="h-[320px] flex items-center justify-center text-sm text-(--portal-standard-muted)">
            Audit activity could not be loaded. Reload the page to try again.
          </div>
        ) : records.length === 0 ? (
          <div className="h-[320px] flex items-center justify-center text-sm text-(--portal-standard-muted)">
            No activity records found for this date range.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={360}>
            <BarChart data={chartData} margin={{ left: 4, right: 16, top: 8 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="month" />
              <YAxis allowDecimals={false} />
              <Tooltip
                cursor={{ fill: 'rgba(59, 130, 246, 0.08)' }}
                formatter={(value) => [Number(value ?? 0).toLocaleString(), 'Events']}
              />
              <Legend />
              {ACTIVITY_FILTERS.map((activity, index) => (
                <Bar
                  key={activity}
                  dataKey={activity}
                  stackId="activity"
                  fill={ACTIVITY_COLORS[index % ACTIVITY_COLORS.length]}
                  radius={[4, 4, 4, 4]}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}

        <div className="mt-3 text-xs text-(--portal-standard-muted)">
          Records loaded: {records.length.toLocaleString()}
          {truncated ? ' (incomplete: more records exist or a page failed to load)' : ''}
        </div>
      </div>

      <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-6 flex flex-col min-h-[320px]">
        <div className="mb-4">
          <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">Audit activity details</h2>
          <p className="text-xs text-(--portal-standard-muted)">
            Created timestamps are shown; audit records typically do not include a last-modified value.
          </p>
        </div>

        <DataTable<DetailRow>
          caption="Audit activity details"
          columns={DETAIL_COLUMNS}
          rows={detailRows.slice(0, detailLimit)}
          getRowKey={(row, index) => `${row.id}-${index}`}
          emptyMessage="No activity detail records found."
          scrollRegion={{ label: 'Audit activity details', maxHeight: '36rem' }}
        />
        {detailRows.length > detailLimit && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-(--portal-standard-muted)">
            <span>Showing {detailLimit.toLocaleString()} of {detailRows.length.toLocaleString()} records</span>
            <button
              type="button"
              className="portal-btn portal-btn-secondary portal-btn-sm"
              onClick={() => setDetailLimit((limit) => limit + DETAIL_PAGE_SIZE)}
            >
              Show {Math.min(DETAIL_PAGE_SIZE, detailRows.length - detailLimit)} more
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function formatUtcTimestamp(value: string): string {
  const parsed = new Date(value)
  if (!value || Number.isNaN(parsed.getTime())) return '-'
  return parsed.toISOString().replace('T', ' ').replace('Z', '')
}

async function fetchAllRecords(queryId: string): Promise<{ records: AuditLogRecord[]; truncated: boolean; failed: boolean }> {
  const walk = await walkCursorPages<AuditLogRecord, string>({
    maxPages: MAX_PAGES,
    fetchPage: async (skipToken) => {
      const res = await fetch(
        `/api/audit-log-queries/${encodeURIComponent(queryId)}/records?top=${PAGE_SIZE}` +
          (skipToken ? `&skipToken=${encodeURIComponent(skipToken)}` : '')
      )
      const raw = await readJson(res)
      if (!res.ok) return null

      const data = raw as AuditLogRecordsResponse
      const items = Array.isArray(data.value) ? data.value : []
      // An empty page ends the walk even when the server still offers a token.
      const next = items.length === 0 ? '' : extractSkipToken(data['@odata.nextLink'])
      return { items, next: next || null }
    },
  })

  return { records: walk.items, truncated: walk.truncated, failed: walk.stopReason === 'failed' }
}

function extractSkipToken(nextLink?: string): string {
  if (!nextLink) return ''
  try {
    const url = new URL(nextLink)
    return url.searchParams.get('$skiptoken') || url.searchParams.get('$skipToken') || ''
  } catch {
    return ''
  }
}
