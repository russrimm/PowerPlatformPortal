import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { LicensingReportRequestSchema, type LicensingReportOperation } from '@/lib/copilot-studio/licensingReportContracts'
import {
  authorizeReportTenant, downloadLicensingReport, LicensingReportError, pollLicensingReport,
  previewLicensingReport, submitLicensingReport, validateReportUrl,
} from '@/lib/copilot-studio/licensingReports.server'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }

function reportError(error: unknown) {
  const response = toClientError(error, {
    fallback: 'Unable to complete the licensing report request. Check API availability and your administrator role.',
    logPrefix: 'Copilot Studio licensing reports',
    ...(error instanceof LicensingReportError && error.diagnostic
      ? { extra: { reportDiagnostic: error.diagnostic } } : {}),
  })
  for (const [key, value] of Object.entries(PRIVATE_HEADERS)) response.headers.set(key, value)
  if (error instanceof LicensingReportError && error.retryAfterSeconds) {
    response.headers.set('Retry-After', String(error.retryAfterSeconds))
  }
  return response
}

// Read-like POST: generates a report artifact, without changing tenant configuration or allocations.
export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'reports.view')
  if (denied) return denied
  const csrf = requireCsrf(request)
  if (csrf) return csrf
  try {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: PRIVATE_HEADERS })
    }
    const parsed = LicensingReportRequestSchema.safeParse(body)
    const tenant = z.uuid().optional().safeParse(request.nextUrl.searchParams.get('tenant') ?? undefined)
    if (!parsed.success || !tenant.success) {
      return NextResponse.json({ error: 'Use valid UTC dates, an end date on or after the start date, and Daily or Summary granularity.' },
        { status: 400, headers: PRIVATE_HEADERS })
    }
    const context = await authorizeReportTenant(tenant.data)
    const audit = {
      request, session, tenantId: context.tenantId, targetId: context.tenantId,
      targetType: 'copilot_studio_licensing_report', service: 'power-platform', requirePersistence: true,
    } as const
    try {
      await logSensitiveActionSuccess({
        ...audit, operation: 'copilotStudio.licensingReport.requested', details: { status: 'requested' },
      })
    } catch (error) {
      return toClientError(error, {
        fallback: 'Audit logging is unavailable. The report was not submitted.',
        status: 503, extra: { auditUnavailable: true }, logPrefix: 'Copilot Studio report request audit',
      })
    }
    let result: LicensingReportOperation
    try {
      result = await submitLicensingReport(parsed.data, context.tenantId, request.signal)
    } catch (error) {
      try {
        await logSensitiveActionFailure({
          ...audit, operation: 'copilotStudio.licensingReport.unconfirmed', error,
          details: { status: 'unconfirmed' },
        })
      } catch {
        logger.error('Copilot Studio report failure audit could not be persisted.')
      }
      return reportError(error)
    }
    let auditWarning = false
    try {
      await logSensitiveActionSuccess({
        ...audit, operation: 'copilotStudio.licensingReport.accepted', details: { status: 'accepted' },
      })
    } catch {
      auditWarning = true
      logger.error('Copilot Studio report acceptance audit could not be persisted.')
    }
    // A failed follow-up audit must not erase an accepted job and invite duplicate submission.
    return NextResponse.json({ ...result, ...(auditWarning ? { auditWarning: true } : {}) },
      { status: 202, headers: PRIVATE_HEADERS })
  } catch (error) {
    return reportError(error)
  }
}

const QuerySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status'), operationUrl: z.string().max(2048), tenant: z.uuid() }).strict(),
  z.object({ action: z.literal('download'), fileUrl: z.string().max(2048), tenant: z.uuid() }).strict(),
  z.object({
    action: z.literal('preview'), fileUrl: z.string().max(2048), tenant: z.uuid(),
    granularity: z.enum(['Daily', 'Summary']),
  }).strict(),
])

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'reports.view')
  if (denied) return denied
  try {
    const params = request.nextUrl.searchParams
    const parsed = QuerySchema.safeParse(Object.fromEntries(params))
    if (!parsed.success || [...params.keys()].some(key => params.getAll(key).length !== 1)) {
      return NextResponse.json({ error: 'Invalid licensing report parameters.' }, { status: 400, headers: PRIVATE_HEADERS })
    }
    const query = parsed.data
    if (query.action === 'status') {
      return NextResponse.json(await pollLicensingReport(query.operationUrl, query.tenant, request.signal), { headers: PRIVATE_HEADERS })
    }
    if (query.action === 'preview') {
      return NextResponse.json(await previewLicensingReport(query.fileUrl, query.tenant, query.granularity, request.signal),
        { headers: PRIVATE_HEADERS })
    }
    const response = await downloadLicensingReport(query.fileUrl, query.tenant, request.signal)
    const archive = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/gzip'
      && !response.headers.get('Content-Encoding')
    const serviceName = validateReportUrl(query.fileUrl, 'files').pathname.split('/').pop()!
    // Node fetch already decoded Content-Encoding. Never relabel decoded text as a gzip archive.
    const fileName = archive ? serviceName : serviceName.replace(/\.gz$/, '')
    return new NextResponse(response.body, { headers: {
      ...PRIVATE_HEADERS, 'Content-Type': archive ? 'application/gzip'
        : serviceName.endsWith('.json.gz') ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
    } })
  } catch (error) {
    return reportError(error)
  }
}
