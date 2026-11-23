import { FunnelIcon } from '@heroicons/react/24/outline'
import { Dispatch, SetStateAction } from 'react'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

type FlowLog = {
  status: string
  endtime?: string
  ttlinseconds?: number
}

type FlowlogsTableRow = {
  flowlogid?: string
  partitionid?: string
  _flowsessionid_value?: string
}

const FLOWLOG_COLUMNS: DataTableColumn<FlowlogsTableRow>[] = [
  { key: 'flowlogid', header: 'flowlogid', className: 'font-mono text-xs wrap-anywhere', cell: (row) => row.flowlogid || '-' },
  { key: 'partitionid', header: 'partitionid', className: 'font-mono text-xs wrap-anywhere', cell: (row) => row.partitionid || '-' },
  {
    key: '_flowsessionid_value',
    header: '_flowsessionid_value',
    className: 'font-mono text-xs wrap-anywhere',
    cell: (row) => row._flowsessionid_value || '-',
  },
]

type FlowLogsFiltersPanelProps = {
  sessionSearch: string
  setSessionSearch: Dispatch<SetStateAction<string>>
  startDate: string
  setStartDate: Dispatch<SetStateAction<string>>
  endDate: string
  setEndDate: Dispatch<SetStateAction<string>>
  minYmd: string
  todayYmd: string
  handleSelectAllInRange: () => void
  selectingAllInRange: boolean
  bulkDeleting: boolean
  directMode: boolean
  setDirectMode: Dispatch<SetStateAction<boolean>>
  handleRunFlowlogsTableQuery: () => void
  instanceUrl: string
  runningFlowlogsTableQuery: boolean
  directBlocked?: boolean
  statusFilter: string
  setStatusFilter: Dispatch<SetStateAction<string>>
  allLogs: FlowLog[]
  ttlZeroFilter: boolean
  setTtlZeroFilter: Dispatch<SetStateAction<boolean>>
  flowlogsTableQueryError: string | null
  flowlogsTableRows: FlowlogsTableRow[]
}

export default function FlowLogsFiltersPanel({
  sessionSearch,
  setSessionSearch,
  startDate,
  setStartDate,
  endDate,
  setEndDate,
  minYmd,
  todayYmd,
  handleSelectAllInRange,
  selectingAllInRange,
  bulkDeleting,
  directMode,
  setDirectMode,
  handleRunFlowlogsTableQuery,
  instanceUrl,
  runningFlowlogsTableQuery,
  directBlocked,
  statusFilter,
  setStatusFilter,
  allLogs,
  ttlZeroFilter,
  setTtlZeroFilter,
  flowlogsTableQueryError,
  flowlogsTableRows,
}: FlowLogsFiltersPanelProps) {
  return (
    <div className="mb-4 space-y-3">
      <div className="flex items-center gap-2">
        <input
          aria-label="Search flow sessions"
          type="text"
          placeholder="Search by FlowSession ID or workflow name..."
          value={sessionSearch}
          onChange={(e) => setSessionSearch(e.target.value)}
          className="flex-1 px-3 py-2 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent text-sm"
        />
        {sessionSearch && (
          <button
            type="button"
            onClick={() => setSessionSearch('')}
            className="px-3 py-2 text-sm text-(--portal-standard-muted) hover:text-(--portal-standard-text)"
          >
            Clear
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor="flow-logs-from-date" className="text-xs text-(--portal-standard-muted)">From</label>
          <input
            id="flow-logs-from-date"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            min={minYmd}
            max={todayYmd}
            className="px-3 py-2 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent text-sm"
          />
          <label htmlFor="flow-logs-to-date" className="text-xs text-(--portal-standard-muted)">To</label>
          <input
            id="flow-logs-to-date"
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            min={minYmd}
            max={todayYmd}
            className="px-3 py-2 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent text-sm"
          />
        </div>

        <button
          type="button"
          onClick={handleSelectAllInRange}
          disabled={!startDate || !endDate || selectingAllInRange || bulkDeleting}
          className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-(--portal-standard-text) bg-(--portal-standard-surface) hover:bg-(--portal-standard-border)/30 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          title={!startDate || !endDate ? 'Choose both dates first' : 'Select all logs in the date range'}
        >
          {selectingAllInRange ? (
            <div className="h-4 w-4 border-2 border-gray-600 dark:border-gray-300 border-t-transparent rounded-full animate-spin" />
          ) : (
            <FunnelIcon className="h-4 w-4" />
          )}
          Select all in range
        </button>

        <button
          type="button"
          aria-pressed={directMode}
          onClick={() => setDirectMode(!directMode)}
          className={`inline-flex items-center gap-2 px-3 py-2 text-sm font-medium rounded-md border transition-colors ${
            directMode
              ? 'bg-amber-500 text-white border-(--portal-standard-warning-text)'
              : 'text-(--portal-standard-text) bg-(--portal-standard-surface) border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30'
          }`}
          title="Query flowlogs table directly (bypasses FlowSession traversal — shows orphaned records whose parent flowsession was deleted)"
        >
          Direct query {directMode ? 'ON' : 'OFF'}
        </button>

        <button
          type="button"
          onClick={handleRunFlowlogsTableQuery}
          disabled={!instanceUrl || runningFlowlogsTableQuery}
          className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-portal-accent-indigo-fg bg-portal-accent-indigo-bg border border-portal-accent-indigo-border hover:bg-black/5 dark:hover:bg-white/10 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          title="Run flowlogs table query with date fallback resolution"
        >
          {runningFlowlogsTableQuery ? (
            <div className="h-4 w-4 border-2 border-portal-accent-indigo-border border-t-transparent rounded-full animate-spin" />
          ) : null}
          Run flowlogs table query
        </button>
      </div>

      {directMode && (
        <div className="rounded-md bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 px-3 py-2 text-xs text-(--portal-standard-warning-text)">
          <strong>Direct mode ON</strong> — querying the flowlogs table directly, bypassing FlowSession traversal.
          {directBlocked
            ? ' Dataverse blocked direct child-table queries in this environment, so results are currently coming from FlowSession traversal (orphaned rows will not appear).'
            : ' Orphaned records (parent flowsession deleted) are now visible.'}
          {' '}Use the <strong>TTL=0</strong> filter below to find records set to expire immediately.
        </div>
      )}

      <div className="flex gap-2 flex-wrap">
        <button
          type="button"
          aria-pressed={statusFilter === 'all'}
          onClick={() => setStatusFilter('all')}
          className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            statusFilter === 'all'
              ? 'bg-(--portal-standard-action) text-white'
              : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
          }`}
        >
          All ({allLogs.length})
        </button>
        <button
          type="button"
          aria-pressed={statusFilter === 'succeeded'}
          onClick={() => setStatusFilter('succeeded')}
          className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            statusFilter === 'succeeded'
              ? 'bg-green-600 text-white'
              : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
          }`}
        >
          Succeeded ({allLogs.filter(log => log.status?.toLowerCase().includes('succeed')).length})
        </button>
        <button
          type="button"
          aria-pressed={statusFilter === 'failed'}
          onClick={() => setStatusFilter('failed')}
          className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            statusFilter === 'failed'
              ? 'bg-red-600 text-white'
              : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
          }`}
        >
          Failed ({allLogs.filter(log => log.status?.toLowerCase().includes('fail')).length})
        </button>
        <button
          type="button"
          aria-pressed={statusFilter === 'running'}
          onClick={() => setStatusFilter('running')}
          className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            statusFilter === 'running'
              ? 'bg-(--portal-standard-action) text-white'
              : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
          }`}
        >
          Running ({allLogs.filter(log => !log.endtime).length})
        </button>
        <button
          type="button"
          aria-pressed={ttlZeroFilter}
          onClick={() => setTtlZeroFilter(!ttlZeroFilter)}
          className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            ttlZeroFilter
              ? 'bg-orange-600 text-white'
              : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
          }`}
          title="Show only records with TTL=0 (instant-expire / orphaned)"
        >
          TTL=0 ({allLogs.filter(log => log.ttlinseconds === 0).length})
        </button>
      </div>

      {(runningFlowlogsTableQuery || flowlogsTableQueryError || flowlogsTableRows.length > 0) && (
        <div className="rounded-md border border-portal-accent-indigo-border bg-portal-accent-indigo-bg p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-portal-accent-indigo-fg">
                Query result: <code>GET &lt;environment url&gt;/api/data/v9.2/flowlogs?$select=flowlogid,partitionid,_flowsessionid_value,createdon,modifiedon,starttime,endtime,data</code>
              </p>
              {!runningFlowlogsTableQuery && !flowlogsTableQueryError && (
                <p className="text-xs text-portal-accent-indigo-fg mt-1">
                  Returned {flowlogsTableRows.length} row(s)
                </p>
              )}
            </div>
          </div>

          {flowlogsTableQueryError ? (
            <p className="mt-2 text-sm text-(--portal-standard-danger-text)">{flowlogsTableQueryError}</p>
          ) : (
            flowlogsTableRows.length > 0 && (
              <div className="mt-3">
                <DataTable
                  caption="Flow logs table query results"
                  columns={FLOWLOG_COLUMNS}
                  rows={flowlogsTableRows}
                  getRowKey={(row, idx) => `${row.flowlogid || 'row'}-${idx}`}
                />
              </div>
            )
          )}
        </div>
      )}
    </div>
  )
}
