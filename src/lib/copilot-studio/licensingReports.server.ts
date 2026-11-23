import 'server-only'

import { randomUUID } from 'node:crypto'
import { gunzip } from 'node:zlib'
import { z } from 'zod'

import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import { CsvLimitError, parseCsvRecords } from '@/lib/csv'
import { fetchWithRetry } from '@/lib/graphFetch'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { GUID_RE } from '@/lib/validators'
import { logger } from '@/lib/logger'
import { requireAccountTenantId } from '@/lib/accountTenant'
import {
  LICENSING_REPORT, LICENSING_REPORT_NAMES, creditColumns, reportColumns,
  LicensingReportBilledDateSchema, LicensingReportRequestSchema, ReportDiagnosticSchema,
  type ReportDiagnostic,
  type LicensingReportName, type LicensingReportOperation, type LicensingReportPreview, type LicensingReportRequest,
} from './licensingReportContracts'

const BASE = 'https://api.powerplatform.com/copilotstudio/licensing/reports'
const VERSION = '2024-10-01'
const MAX_COMPRESSED_BYTES = 8 * 1024 * 1024
const MAX_CSV_BYTES = 32 * 1024 * 1024
const MAX_PREVIEW_ROWS = 50_000

export class LicensingReportError extends Error {
  constructor(readonly status = 502, readonly retryAfterSeconds?: number, readonly diagnostic?: ReportDiagnostic) {
    super('Copilot Studio licensing report request could not be completed.')
    this.name = 'LicensingReportError'
  }
}

async function rejectionDiagnostic(
  response: Response, operation: ReportDiagnostic['operation'], file: boolean,
): Promise<ReportDiagnostic> {
  const diagnostic: ReportDiagnostic = {
    referenceId: randomUUID(), operation, status: response.status, bodyFormat: file ? 'not-read' : 'not-json',
  }
  for (const header of ['x-ms-request-id', 'request-id', 'x-ms-correlation-request-id']) {
    const parsed = z.uuid().safeParse(response.headers.get(header))
    if (parsed.success) { diagnostic.requestId = parsed.data; break }
  }
  // JSON API responses are already buffered with a 64 KiB limit; never buffer a download.
  if (!file && /^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
    let body: unknown
    try {
      body = JSON.parse(await response.text())
      diagnostic.bodyFormat = 'json'
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      diagnostic.bodyFormat = 'invalid-json'
    }
    const parsed = z.object({ error: z.object({ code: ReportDiagnosticSchema.shape.code }) }).safeParse(body)
    if (parsed.success && parsed.data.error.code) diagnostic.code = parsed.data.error.code
  }
  return diagnostic
}

/** Only the supplied API contract's exact origin, report, resource path, and version are trusted. */
export function validateReportUrl(value: string, kind: 'operations' | 'files'): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new LicensingReportError(400)
  }
  const prefix = '/copilotstudio/licensing/reports/'
  const [report, resource, segment = '', ...rest] = url.pathname.slice(prefix.length).split('/')
  if (
    value.length > 2048 || url.origin !== 'https://api.powerplatform.com' ||
    url.username || url.password || url.hash || !url.pathname.startsWith(prefix) ||
    !LICENSING_REPORT_NAMES.some(name => name.toLowerCase() === report.toLowerCase()) || resource !== kind || rest.length !== 0 ||
    !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,499}$/.test(segment) ||
    segment.includes('..') || (kind === 'files' && !/\.(csv|json)\.gz$/.test(segment)) ||
    [...url.searchParams].length !== 1 || url.searchParams.get('api-version') !== VERSION
  ) throw new LicensingReportError(400)
  return url
}

export async function authorizeReportTenant(tenantId?: string) {
  const context = await authorizeTenant('reports.view', tenantId)
  const configured = await requireAccountTenantId()
  // The existing delegated helper acquires in the configured tenant, not the selected secondary tenant.
  if (!configured || !GUID_RE.test(configured) || configured.toLowerCase() !== context.tenantId.toLowerCase()) {
    throw new TenantAccessError('Licensing reports require the configured delegated tenant.', 403)
  }
  return context
}

function retrySeconds(response: Response): number | null {
  const header = response.headers.get('Retry-After')
  const seconds = header && /^\d+$/.test(header) ? Number(header) : NaN
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86_400 ? seconds : null
}

function runningOperation(response: Response, operationUrl: string, tenantId: string): LicensingReportOperation {
  const retryAfterSeconds = retrySeconds(response)
  if (retryAfterSeconds === null) logger.warn('Copilot licensing report polling paused: invalid or missing Retry-After.')
  return { status: 'Running', operationUrl, tenantId, retryAfterSeconds,
    ...(retryAfterSeconds === null ? { pollingWarning: true } : {}) }
}

function reportNameFromUrl(url: URL): LicensingReportName {
  const segment = url.pathname.split('/')[4]
  const name = LICENSING_REPORT_NAMES.find(name => name.toLowerCase() === segment?.toLowerCase())
  if (!name) throw new LicensingReportError()
  return name
}

async function reportRequest(url: URL, tenantId: string | undefined, init: RequestInit, file = false) {
  const context = await authorizeReportTenant(tenantId)
  const token = await getPowerPlatformTokenForUser()
  let response: Response
  try {
    const options: RequestInit = {
      ...init,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(init.signal ? [init.signal] : [])]),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: file ? 'application/gzip' : 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    }
    response = file ? await fetch(url.href, options) : await fetchWithRetry(url.href, options, {
      // POST is not idempotent. GET retries remain explicit so long Retry-After values are not clamped.
      maxAttempts: 1, timeoutMs: 60_000, maxResponseBytes: 64 * 1024,
      label: 'copilot-licensing-report', recordDiagnostics: false,
    })
  } catch {
    throw new LicensingReportError()
  }
  if (!response.ok) {
    const operation = file ? 'download' : init.method === 'POST' ? 'submit' : 'status'
    const diagnostic = await rejectionDiagnostic(response, operation, file)
    logger.error('Copilot Studio licensing report provider rejected a request.', diagnostic)
    if (!response.bodyUsed) await response.body?.cancel()
    throw new LicensingReportError(response.status, response.status === 429 ? retrySeconds(response) ?? undefined : undefined, diagnostic)
  }
  return { response, tenantId: context.tenantId }
}

function location(response: Response, kind: 'operations' | 'files'): string {
  const value = response.headers.get('Location')
  if (!value) throw new LicensingReportError()
  try {
    return validateReportUrl(value, kind).href
  } catch {
    throw new LicensingReportError()
  }
}

export async function submitLicensingReport(
  input: LicensingReportRequest, tenantId?: string, signal?: AbortSignal,
): Promise<LicensingReportOperation> {
  const { reportName, ...body } = LicensingReportRequestSchema.parse(input)
  const result = await reportRequest(new URL(`${BASE}/${reportName}?api-version=${VERSION}`), tenantId, {
    method: 'POST', body: JSON.stringify(body), signal,
  })
  if (result.response.status !== 202) throw new LicensingReportError()
  const operationUrl = location(result.response, 'operations')
  if (reportNameFromUrl(new URL(operationUrl)) !== reportName) throw new LicensingReportError()
  return runningOperation(result.response, operationUrl, result.tenantId)
}

const StatusSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('Running') }),
  z.object({ status: z.literal('Succeeded'), fileName: z.string().min(1).max(500) }),
  z.object({ status: z.literal('Failed'), error: z.unknown().optional() }),
])

export async function pollLicensingReport(
  operationUrl: string, tenantId: string, signal?: AbortSignal,
): Promise<LicensingReportOperation> {
  const url = validateReportUrl(operationUrl, 'operations')
  const result = await reportRequest(url, tenantId, { signal })
  if (result.response.status !== 200) throw new LicensingReportError()
  let body: unknown
  try {
    body = await result.response.json()
  } catch {
    throw new LicensingReportError()
  }
  const parsed = StatusSchema.safeParse(body)
  if (!parsed.success) throw new LicensingReportError()
  const scope = { tenantId: result.tenantId }
  switch (parsed.data.status) {
    case 'Running':
      return runningOperation(result.response, url.href, result.tenantId)
    case 'Failed':
      // Provider text is untrusted and may include internal diagnostics.
      return { ...scope, status: 'Failed', error: 'Report generation failed. Submit a new request to try again.' }
    case 'Succeeded': {
      const fileUrl = location(result.response, 'files')
      const fileName = new URL(fileUrl).pathname.split('/').pop()
      if (fileName !== parsed.data.fileName || reportNameFromUrl(new URL(fileUrl)) !== reportNameFromUrl(url)) {
        throw new LicensingReportError()
      }
      return { ...scope, status: 'Succeeded', fileUrl, fileName: parsed.data.fileName }
    }
  }
}

export async function downloadLicensingReport(fileUrl: string, tenantId: string, signal?: AbortSignal) {
  const url = validateReportUrl(fileUrl, 'files')
  const result = await reportRequest(url, tenantId, { signal }, true)
  const type = result.response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  const format = url.pathname.endsWith('.json.gz') ? 'json' : 'csv'
  const supportedType = type === 'application/gzip' || type === (format === 'json' ? 'application/json' : 'text/csv')
  const encoding = result.response.headers.get('Content-Encoding')?.trim().toLowerCase()
  if (result.response.status !== 200 || !supportedType || (encoding && encoding !== 'gzip') || !result.response.body) {
    await result.response.body?.cancel()
    throw new LicensingReportError()
  }
  return result.response
}

export async function previewLicensingReport(
  fileUrl: string, tenantId: string, granularity: LicensingReportRequest['granularity'], signal?: AbortSignal,
): Promise<LicensingReportPreview> {
  const response = await downloadLicensingReport(fileUrl, tenantId, signal)
  if (!response.body) throw new LicensingReportError()
  const archive = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/gzip'
    && !response.headers.get('Content-Encoding')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > (archive ? MAX_COMPRESSED_BYTES : MAX_CSV_BYTES)) throw new LicensingReportError(413)
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  const content = archive ? await new Promise<Buffer>((resolve, reject) => {
    gunzip(Buffer.concat(chunks), { maxOutputLength: MAX_CSV_BYTES }, (error, buffer) => {
      if (error) reject(new LicensingReportError('code' in error && error.code === 'ERR_BUFFER_TOO_LARGE' ? 413 : 502))
      else resolve(buffer)
    })
  }) : Buffer.concat(chunks)
  const url = validateReportUrl(fileUrl, 'files')
  const reportName = reportNameFromUrl(url)
  return url.pathname.endsWith('.json.gz')
    ? parseLicensingReportJson(content.toString('utf8'), tenantId, granularity, reportName)
    : parseLicensingReportCsv(content.toString('utf8'), tenantId, granularity, reportName)
}

export function parseLicensingReportCsv(
  csv: string, tenantId: string, granularity: LicensingReportRequest['granularity'],
  reportName: LicensingReportName = LICENSING_REPORT,
): LicensingReportPreview {
  let records: string[][]
  try {
    records = parseCsvRecords(csv, { maxRecords: MAX_PREVIEW_ROWS + 1, maxFields: 256 })
  } catch (error) {
    if (error instanceof CsvLimitError) throw new LicensingReportError(413)
    throw new LicensingReportError()
  }
  const headers = records.shift()
  const required = [...creditColumns(reportName), ...(granularity === 'Daily'
    ? [reportName === 'FeatureDetailsPerResource' ? 'ConsumptionDate' : 'BilledDate'] : [])]
  if (!headers?.length || headers.some(header => !header) || new Set(headers).size !== headers.length ||
    required.some(name => !headers.includes(name))) throw new LicensingReportError()
  if (records.length > MAX_PREVIEW_ROWS) throw new LicensingReportError(413)
  validateReportRows(headers, records, tenantId, reportName)
  return { headers, rows: records }
}

function validateReportRows(headers: string[], records: string[][], tenantId: string, reportName: LicensingReportName) {
  const tenantIndex = headers.indexOf('TenantID')
  const numeric = [...creditColumns(reportName), ...(headers.includes('AllocatedCapacityPackCredits')
    ? ['AllocatedCapacityPackCredits'] : [])]
  for (const row of records) {
    if (row.length !== headers.length ||
      (tenantIndex >= 0 && row[tenantIndex] && row[tenantIndex].toLowerCase() !== tenantId.toLowerCase())) {
      throw new LicensingReportError()
    }
    for (const name of numeric) {
      const index = headers.indexOf(name)
      if (index < 0 || !/^-?\d+(?:\.\d+)?$/.test(row[index]) || !Number.isFinite(Number(row[index]))) {
        throw new LicensingReportError()
      }
    }
    const dateIndex = headers.indexOf(reportName === 'FeatureDetailsPerResource' ? 'ConsumptionDate' : 'BilledDate')
    if (dateIndex >= 0 && !LicensingReportBilledDateSchema.safeParse(row[dateIndex]).success) throw new LicensingReportError()
  }
}

function parseLicensingReportJson(
  text: string, tenantId: string, granularity: LicensingReportRequest['granularity'], reportName: LicensingReportName,
): LicensingReportPreview {
  let body: unknown
  const decimalText = new WeakMap<object, Record<string, string>>()
  const numericColumns = [...creditColumns(reportName), 'AllocatedCapacityPackCredits']
  try {
    // Node 22+ supplies the original JSON number token, preserving decimal(20,2)
    // text for the table while schema validation still rejects quoted quantities.
    body = JSON.parse(text, function (this: object, key: string, value: unknown, context?: { source?: string }) {
      if (typeof value === 'number' && numericColumns.includes(key)) {
        const values = decimalText.get(this) ?? {}
        if (!context?.source) throw new LicensingReportError()
        values[key] = context.source
        decimalText.set(this, values)
      }
      return value
    })
  } catch { throw new LicensingReportError() }
  const parsed = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).safeParse(body)
  if (!parsed.success) throw new LicensingReportError()
  if (parsed.data.length > MAX_PREVIEW_ROWS) throw new LicensingReportError(413)
  const headers: string[] = [...reportColumns(reportName, granularity)]
  for (const row of parsed.data) {
    for (const name of creditColumns(reportName)) {
      if (typeof row[name] !== 'number') throw new LicensingReportError()
    }
    if (granularity === 'Daily' && !row[reportName === 'FeatureDetailsPerResource' ? 'ConsumptionDate' : 'BilledDate']) {
      throw new LicensingReportError()
    }
    for (const name of Object.keys(row)) if (!headers.includes(name)) headers.push(name)
  }
  if (headers.length > 256) throw new LicensingReportError(413)
  const sourceRows: unknown[] = Array.isArray(body) ? body : []
  const rows = parsed.data.map((row, index) => {
    const original = sourceRows[index]
    const numbers = original && typeof original === 'object' ? decimalText.get(original) : undefined
    return headers.map(header => numbers?.[header] ?? (row[header] == null ? '' : String(row[header])))
  })
  validateReportRows(headers, rows, tenantId, reportName)
  return { headers, rows }
}
