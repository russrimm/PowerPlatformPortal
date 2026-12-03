'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  defaultReportDates, LicensingReportRequestSchema, ReportDiagnosticSchema, reportColumns, REPORT_COLUMN_DESCRIPTIONS,
  type LicensingReportOperation, type LicensingReportPreview, type LicensingReportRequest,
} from '@/lib/copilot-studio/licensingReportContracts'
import { useActiveTenant } from '@/lib/hooks/useActiveTenant'
import { isTenantSwitchPending, TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'
import { parseApiErrorResponse } from '@/lib/clientApiError'
import { AccessStateNotice } from '@/components/ui/access-state'
import { accessStateForCause, resolveAccessState, type AccessState } from '@/lib/accessState'

import CreditConsumptionOverview from './CreditConsumptionOverview'

const API = '/api/power-platform/copilot-studio/licensing-reports'
const SUBJECT = 'Copilot Credit reports'
const PAGE_SIZE = 50
const MAX_AUTOMATIC_POLLS = 12

interface PreviewRow {
  id: number
  cells: string[]
}

function reportUrl(params: Record<string, string>) {
  return `${API}?${new URLSearchParams(params)}`
}

class ReportRequestError extends Error {
  constructor(message: string, readonly retryAfterSeconds = 0, readonly status = 500,
    readonly auditUnavailable = false, readonly diagnosticText = '', readonly access: AccessState | null = null) {
    super(message)
  }
}

async function readReport<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' })
  if (!response.ok) {
    const displayed = await parseApiErrorResponse(response.clone(), 'Copilot Credit reports')
    const body: unknown = await response.json().catch(() => null)
    const auditUnavailable = response.status === 503 && !!body && typeof body === 'object'
      && 'auditUnavailable' in body && body.auditUnavailable === true
    const diagnostic = ReportDiagnosticSchema.safeParse(body && typeof body === 'object'
      && 'reportDiagnostic' in body ? body.reportDiagnostic : undefined)
    const diagnosticText = diagnostic.success && diagnostic.data.status === response.status
      ? ` Diagnostic reference: ${diagnostic.data.referenceId}. Provider HTTP ${diagnostic.data.status} (${diagnostic.data.operation})${diagnostic.data.code ? `; code: ${diagnostic.data.code}` : ''}${diagnostic.data.requestId ? `; request ID: ${diagnostic.data.requestId}` : ''}.`
      : ''
    const access = auditUnavailable ? null
      : resolveAccessState({ status: response.status, body }, { subject: SUBJECT })
        ?? (response.status === 403 ? accessStateForCause({ cause: 'service_denied' }, { subject: SUBJECT }) : null)
    const message = ['consent', 'interaction', 'reauth'].includes(displayed.kind) ? displayed.message
      : auditUnavailable ? 'Audit logging is unavailable. The report was not submitted. Contact your portal administrator to restore durable audit storage.'
        : response.status === 403 ? 'The request was refused.'
          : response.status === 404 ? 'The API may not be enabled for this tenant, or this operation/file is unavailable.'
            : response.status === 413 ? 'This report exceeds the preview limit. Download the original gzip file or request a smaller date range.'
              : response.status === 429 ? 'The service rejected this request. No automatic retry is made; follow Retry-After when provided.'
                : 'The report request failed. Check API availability and try again.'
    const retry = Number(response.headers.get('Retry-After'))
    throw new ReportRequestError(message + diagnosticText, Number.isFinite(retry) && retry > 0 ? retry : 0,
      response.status, auditUnavailable, diagnosticText, access)
  }
  return response.json() as Promise<T>
}

export default function LicensingReportsPanel() {
  const { tenant, error, isLoading } = useActiveTenant()
  if (error) return <p role="alert">Unable to resolve the active tenant. Reload the page before requesting a report.</p>
  if (isLoading || !tenant) return <p role="status">Loading report tenant...</p>
  return <TenantLicensingReports key={tenant.tenantId} tenantId={tenant.tenantId} tenantName={tenant.displayName} />
}

export function TenantLicensingReports({ tenantId, tenantName }: { tenantId: string; tenantName: string }) {
  const [dates] = useState(defaultReportDates)
  const [startDate, setStartDate] = useState(dates.startDate)
  const [endDate, setEndDate] = useState(dates.endDate)
  const [reportName, setReportName] = useState<LicensingReportRequest['reportName']>('FeatureDetailsPerResource')
  const [format, setFormat] = useState<LicensingReportRequest['format']>('csv')
  const [granularity, setGranularity] = useState<LicensingReportRequest['granularity']>('Summary')
  const [resumeUrl, setResumeUrl] = useState('')
  const [requested, setRequested] = useState<LicensingReportRequest | null>(null)
  const [operation, setOperation] = useState<LicensingReportOperation | null>(null)
  const [preview, setPreview] = useState<LicensingReportPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [failure, setFailure] = useState<{ message: string; access: AccessState | null } | null>(null)
  const error = failure?.message ?? null
  const setError = useCallback((message: string | null) => setFailure(message === null ? null : { message, access: null }), [])
  const showFailure = useCallback((cause: unknown, message: string) => setFailure({ message, access: cause instanceof ReportRequestError ? cause.access : null }), [])
  const [auditWarning, setAuditWarning] = useState(false)
  const [nextPollAt, setNextPollAt] = useState(0)
  const [coolingDown, setCoolingDown] = useState(false)
  const [polls, setPolls] = useState(0)
  const [page, setPage] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const inFlight = useRef(false)
  const [scopeChanging, setScopeChanging] = useState(isTenantSwitchPending)
  useEffect(() => {
    const cancel = () => {
      controller.current?.abort()
      inFlight.current = false
      setScopeChanging(true)
      setOperation(null)
      setPreview(null)
    }
    window.addEventListener(TENANT_SWITCH_STARTED, cancel)
    return () => {
      window.removeEventListener(TENANT_SWITCH_STARTED, cancel)
      controller.current?.abort()
    }
  }, [])

  const acceptOperation = useCallback((value: LicensingReportOperation) => {
    if (value.tenantId !== tenantId) throw new Error('The report tenant changed. Submit a new request.')
    setOperation(value)
    if (value.auditWarning) setAuditWarning(true)
    if (value.status === 'Running') {
      setNextPollAt(value.retryAfterSeconds === null ? 0 : Date.now() + value.retryAfterSeconds * 1000)
      if (value.pollingWarning) setError('The service returned no valid Retry-After. Automatic polling is paused. Retain the operation URL and inspect the response before resuming; do not submit another report.')
    }
  }, [tenantId, setError])

  useEffect(() => {
    const delay = nextPollAt - Date.now()
    setCoolingDown(delay > 0)
    if (delay <= 0) return
    const timer = setTimeout(() => setCoolingDown(false), delay)
    return () => clearTimeout(timer)
  }, [nextPollAt])

  async function submit() {
    if (inFlight.current || isTenantSwitchPending() || scopeChanging || Date.now() < nextPollAt) return
    const parsed = LicensingReportRequestSchema.safeParse({ startDate, endDate, granularity, reportName, format })
    if (!parsed.success) {
      setError('Enter valid UTC dates with an end date on or after the start date.')
      return
    }

    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    inFlight.current = true
    setBusy(true)
    setError(null)
    setAuditWarning(false)
    setOperation(null)
    setPreview(null)
    setPage(0)
    setPolls(0)
    setNextPollAt(0)
    setRequested(parsed.data)
    try {
      const result = await readReport<LicensingReportOperation>(reportUrl({ tenant: tenantId }), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data), signal: current.signal,
      })
      if (!current.signal.aborted) acceptOperation(result)
    } catch (cause) {
      if (!current.signal.aborted) {
        showFailure(cause, cause instanceof ReportRequestError && (cause.status < 500 || cause.auditUnavailable) ? cause.message
          : `The submission outcome is unknown. Check the Power Platform admin center before submitting again.${cause instanceof ReportRequestError ? cause.diagnosticText : ''}`)
        if (cause instanceof ReportRequestError && cause.retryAfterSeconds) {
          setNextPollAt(Date.now() + cause.retryAfterSeconds * 1000)
        }
      }
    } finally {
      if (!current.signal.aborted) {
        inFlight.current = false
        setBusy(false)
      }
    }
  }

  async function resume() {
    if (inFlight.current || scopeChanging || isTenantSwitchPending() || Date.now() < nextPollAt) return
    const parsed = LicensingReportRequestSchema.safeParse({ startDate, endDate, granularity, reportName, format })
    if (!parsed.success) { setError('Set the original report dates and granularity before resuming.'); return }
    let url: URL
    try { url = new URL(resumeUrl) } catch { setError('Enter the original absolute operation URL.'); return }
    if (url.pathname.split('/')[4]?.toLowerCase() !== reportName.toLowerCase()) {
      setError('Select the report type that matches the original operation URL.')
      return
    }
    const current = new AbortController()
    controller.current?.abort()
    controller.current = current
    inFlight.current = true
    setBusy(true)
    setError(null)
    setPreview(null)
    setPage(0)
    setPolls(0)
    setRequested(parsed.data)
    try {
      const result = await readReport<LicensingReportOperation>(reportUrl({
        action: 'status', tenant: tenantId, operationUrl: resumeUrl,
      }), { signal: current.signal })
      if (!current.signal.aborted) acceptOperation(result)
    } catch (cause) {
      if (!current.signal.aborted) showFailure(cause, cause instanceof ReportRequestError ? cause.message : 'Unable to resume the operation. No new report was submitted.')
    } finally {
      if (!current.signal.aborted) { inFlight.current = false; setBusy(false) }
    }
  }

  const checkStatus = useCallback(async () => {
    if (operation?.status !== 'Running' || inFlight.current || isTenantSwitchPending() || scopeChanging || Date.now() < nextPollAt) return
    const current = new AbortController()
    controller.current = current
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await readReport<LicensingReportOperation>(reportUrl({
        action: 'status', tenant: tenantId, operationUrl: operation.operationUrl,
      }), { signal: current.signal })
      if (!current.signal.aborted) {
        acceptOperation(result)
        setPolls(count => count + 1)
      }
    } catch (cause) {
      if (!current.signal.aborted) {
        showFailure(cause, cause instanceof ReportRequestError ? cause.message : 'Unable to check report status. The report has not been resubmitted.')
        if (cause instanceof ReportRequestError && cause.retryAfterSeconds) {
          setNextPollAt(Date.now() + cause.retryAfterSeconds * 1000)
        }
      }
    } finally {
      if (!current.signal.aborted) {
        inFlight.current = false
        setBusy(false)
      }
    }
  }, [operation, nextPollAt, tenantId, acceptOperation, scopeChanging, showFailure, setError])

  useEffect(() => {
    if (operation?.status !== 'Running' || operation.retryAfterSeconds === null || busy || error || polls >= MAX_AUTOMATIC_POLLS) return
    const timer = setTimeout(() => void checkStatus(), Math.max(0, nextPollAt - Date.now()))
    return () => clearTimeout(timer)
  }, [operation, nextPollAt, busy, error, polls, checkStatus])

  async function loadPreview() {
    if (operation?.status !== 'Succeeded' || !requested || inFlight.current || isTenantSwitchPending() || scopeChanging || Date.now() < nextPollAt) return
    const current = new AbortController()
    controller.current = current
    inFlight.current = true
    setLoadingPreview(true)
    setError(null)
    try {
      const result = await readReport<LicensingReportPreview>(reportUrl({
        action: 'preview', fileUrl: operation.fileUrl, tenant: tenantId, granularity: requested.granularity,
      }), { signal: current.signal })
      if (!current.signal.aborted) setPreview(result)
    } catch (cause) {
      if (!current.signal.aborted) {
        showFailure(cause, cause instanceof ReportRequestError ? cause.message : 'Unable to load the report preview. The original download remains available.')
        if (cause instanceof ReportRequestError && cause.retryAfterSeconds) {
          setNextPollAt(Date.now() + cause.retryAfterSeconds * 1000)
        }
      }
    } finally {
      if (!current.signal.aborted) {
        inFlight.current = false
        setLoadingPreview(false)
      }
    }
  }

  const running = operation?.status === 'Running'
  const locked = busy || loadingPreview || running || coolingDown || scopeChanging
  const pages = Math.ceil((preview?.rows.length ?? 0) / PAGE_SIZE)
  const previewColumns = useMemo<DataTableColumn<PreviewRow>[]>(() => (preview?.headers ?? []).map((header, column) => ({
    key: `${column}:${header}`,
    header,
    label: header,
    className: 'max-w-xs break-words',
    cell: row => row.cells[column] || 'Not provided',
  })), [preview?.headers])
  const pageRows = useMemo<PreviewRow[]>(() => (preview?.rows ?? [])
    .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
    .map((cells, index) => ({ id: page * PAGE_SIZE + index, cells })), [preview?.rows, page])
  return (
    <section className="portal-card min-w-0 space-y-4 rounded-xl border p-4" aria-labelledby="licensing-report-title">
      <div>
        <h2 id="licensing-report-title" className="text-xl font-semibold">Copilot Studio licensing reports</h2>
        <p className="mt-2 break-words text-sm">Tenant: {tenantName} ({tenantId}). This report covers all environments, not the environment selected in other views.</p>
        <p className="mt-2 text-sm">FeatureDetailsPerResource reports billed and nonbilled credits by agent/resource and feature. BillingDetailsPerEnvironment reports capacity-pack and pay-as-you-go funding. These classifications and processing dates differ; totals are not guaranteed to reconcile.</p>
        <p className="mt-2 text-sm">Public preview; sovereign clouds are not supported. Requires delegated user access with Global Administrator, Power Platform Administrator, or Dynamics 365 Administrator. Generation can take several minutes. Application-only tokens are not supported.</p>
      </div>
      <form className="flex flex-wrap items-end gap-4" onSubmit={event => { event.preventDefault(); void submit() }}>
        <label className="min-w-0 text-sm">Report
          <select value={reportName} disabled={locked} onChange={event => setReportName(event.target.value === 'FeatureDetailsPerResource' ? 'FeatureDetailsPerResource' : 'BillingDetailsPerEnvironment')}
            className="portal-input mt-1 block min-h-11 w-full">
            <option value="FeatureDetailsPerResource">Feature usage by agent/resource</option>
            <option value="BillingDetailsPerEnvironment">Billing by environment</option>
          </select>
        </label>
        <label className="min-w-0 text-sm">Start date (UTC, inclusive)
          <input type="date" required value={startDate} disabled={locked} onChange={event => setStartDate(event.target.value)}
            className="portal-input mt-1 block min-h-11 w-full" />
        </label>
        <label className="min-w-0 text-sm">End date (UTC, inclusive)
          <input type="date" required min={startDate} value={endDate} disabled={locked} onChange={event => setEndDate(event.target.value)}
            className="portal-input mt-1 block min-h-11 w-full" />
        </label>
        <label className="min-w-0 text-sm">Granularity
          <select value={granularity} disabled={locked} onChange={event => setGranularity(event.target.value === 'Summary' ? 'Summary' : 'Daily')}
            className="portal-input mt-1 block min-h-11 w-full">
            <option value="Daily">Daily</option><option value="Summary">Summary</option>
          </select>
        </label>
        <label className="min-w-0 text-sm">Format
          <select value={format} disabled={locked} onChange={event => setFormat(event.target.value === 'json' ? 'json' : 'csv')}
            className="portal-input mt-1 block min-h-11 w-full">
            <option value="csv">CSV</option><option value="json">JSON</option>
          </select>
        </label>
        <button type="submit" disabled={locked} className="portal-btn portal-btn-primary">{busy && !operation ? 'Submitting...' : 'Generate report'}</button>
      </form>
      <p className="text-sm">Defaults cover the previous 14 complete UTC days. The reporting lookback is 30 days by default; the service validates its permitted dates. Summary sums consumption per combination of dimensions and omits dates and daily allocation. Late data and corrections can change recent reports. Reuse downloads rather than repeatedly submitting the same range.</p>
      <details>
        <summary className="cursor-pointer font-medium">Resume an existing report</summary>
        <p className="mt-2 text-sm">Set the original report type, date range, and granularity above, then paste its unchanged operation URL. This checks the existing job without submitting another report.</p>
        <label className="mt-2 block text-sm">Operation URL
          <input type="url" value={resumeUrl} disabled={locked} onChange={event => setResumeUrl(event.target.value)}
            className="portal-input mt-1 block min-h-11 w-full" />
        </label>
        <button type="button" disabled={locked || !resumeUrl} className="portal-btn portal-btn-secondary mt-2" onClick={() => void resume()}>Resume report</button>
      </details>
      <details>
        <summary className="cursor-pointer font-medium">Report field reference</summary>
        <dl className="mt-3 space-y-3 text-sm">{reportColumns(reportName, granularity).map(column => <div key={column}>
          <dt className="font-semibold">{column}</dt><dd>{REPORT_COLUMN_DESCRIPTIONS[column]}</dd>
        </div>)}</dl>
      </details>
      {scopeChanging && <p role="status">Tenant scope changed. Reopen Licensing reports after the tenant switch finishes.</p>}
      {requested && operation && <p className="text-sm">Requested: {requested.reportName}, {requested.startDate} through {requested.endDate} (UTC, inclusive), {requested.granularity}, {requested.format}.</p>}
      {running && <div className="space-y-2">
        <label className="block text-sm">Retain this operation URL to resume after signing in or reopening the view
          <input readOnly value={operation.operationUrl} className="portal-input mt-1 block min-h-11 w-full" />
        </label>
        <p role="status">{busy ? 'Checking report status...' : `Report running. Next status check no earlier than ${new Date(nextPollAt).toLocaleTimeString()}.`}
          {polls >= MAX_AUTOMATIC_POLLS ? ' Automatic polling paused after 12 checks; check manually to continue.' : ' Keep this view open for automatic polling.'}
        </p>
        <button type="button" className="portal-btn portal-btn-secondary" disabled={busy || coolingDown} onClick={() => void checkStatus()}>
          Check status (respects Retry-After)
        </button>
      </div>}
      {operation?.status === 'Failed' && <p role="alert">{operation.error}</p>}
      {operation?.status === 'Succeeded' && <div className="space-y-3">
        <p role="status" className="break-words">Report generated: {operation.fileName}</p>
        <div className="flex flex-wrap gap-2">
          <a className="portal-btn portal-btn-secondary" download aria-disabled={coolingDown || undefined}
            onClick={event => { if (isTenantSwitchPending() || coolingDown) event.preventDefault() }} href={reportUrl({
            action: 'download', fileUrl: operation.fileUrl, tenant: tenantId,
          })}>Download report ({operation.fileName.endsWith('.json.gz') ? 'JSON' : 'CSV'})</a>
          <button type="button" disabled={loadingPreview || busy || coolingDown} className="portal-btn portal-btn-secondary" onClick={() => void loadPreview()}>
            {loadingPreview ? 'Loading report...' : 'View report data'}
          </button>
        </div>
        <p className="text-sm">View report data lists every returned row. Standard gzip transfer encoding is decoded automatically and saved as CSV or JSON; raw gzip archives retain .gz and need local decompression. Preview limits: 8 MiB for raw archives, 32 MiB decoded, 50,000 rows, 256 columns. Larger files remain downloadable.</p>
      </div>}
      {failure?.access && <AccessStateNotice state={failure.access} headingLevel={3} />}
      {error && !failure?.access && <p role="alert" className="[overflow-wrap:anywhere]">{error}</p>}
      {auditWarning && <p role="alert">The report request was accepted, but its acceptance audit could not be saved. Do not resubmit it; check the existing operation and contact your portal administrator.</p>}
      {error && coolingDown && <p role="status">Retry no earlier than {new Date(nextPollAt).toLocaleTimeString()}.</p>}
      {preview && requested && <CreditConsumptionOverview preview={preview} requested={requested} />}
      {preview && <div className="space-y-3">
        <p role="status">{preview.rows.length === 0 ? 'The report contains no qualifying rows for this range.' : `${preview.rows.length} report rows. CSV values retain their original decimal text.`}</p>
        <DataTable<PreviewRow>
          caption={`Copilot Credit ${requested?.reportName}, ${requested?.granularity}`}
          columns={previewColumns}
          rows={pageRows}
          getRowKey={row => String(row.id)}
          emptyMessage="No qualifying report rows for this range."
          scrollRegion={{ label: 'Scrollable licensing report', maxHeight: '40rem' }}
          pagination={pages > 1 ? {
            page: page + 1, pageSize: PAGE_SIZE, totalItems: preview.rows.length,
            onPageChange: next => setPage(next - 1),
          } : undefined}
        />
      </div>}
    </section>
  )
}
