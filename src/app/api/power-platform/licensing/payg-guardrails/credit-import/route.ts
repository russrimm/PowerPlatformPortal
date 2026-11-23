import { NextRequest, NextResponse } from 'next/server'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { CreditImportMetadataSchema } from '@/lib/schemas/payg-guardrails'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import {
  safeParseCreditReportCsv,
} from '@/lib/power-platform/payg-guardrails/creditImport'
import {
  getCreditImport,
  saveCreditImport,
} from '@/lib/power-platform/payg-guardrails/store'
import { requireAddonInstalled } from '@/lib/power-platform/payg-guardrails/addonGuard'
import { authorizeTenant } from '@/lib/dal/authorized-tenant'

export const runtime = 'nodejs'

/**
 * Import a documented FeatureDetailsPerResource CSV or compatible admin-center
 * export. This replaces the guardrail's stored snapshot; it is not a live feed.
 *
 * GET  — the current import's per-environment breakdown.
 * POST — replace it with a newly uploaded CSV (multipart form data, field `file`).
 */

/**
 * Cap on the uploaded file. Tenant-wide per-agent exports run to a few MB; this
 * bound stops an oversized upload being buffered into memory before the parser
 * ever sees it.
 */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { tenantId } = await authorizeTenant('reports.view')
    const record = await getCreditImport(tenantId)

    if (!record) {
      return NextResponse.json({ imported: false, creditImport: null })
    }

    return NextResponse.json({ imported: true, creditImport: record })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to load the imported credit report',
      logPrefix: 'PAYG Credit Import',
    })
  }
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const auditBase = {
    request,
    session,
    operation: 'Import Copilot Studio credit consumption report',
    service: 'PowerPlatform',
    targetType: 'creditReport',
  } as const

  try {
    const { tenantId } = await authorizeTenant('portal.write')

    const notInstalled = await requireAddonInstalled(tenantId)
    if (notInstalled) return notInstalled

    const contentType = request.headers.get('content-type') || ''
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      return NextResponse.json(
        { error: 'Upload the CSV as multipart/form-data with a "file" field' },
        { status: 400 }
      )
    }

    const form = await request.formData()
    const file = form.get('file')

    if (!file || typeof file === 'string') {
      return NextResponse.json({ error: 'No file was uploaded' }, { status: 400 })
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: 'That file is larger than the 25 MB limit' },
        { status: 413 }
      )
    }

    if (file.size === 0) {
      return NextResponse.json({ error: 'The uploaded file is empty' }, { status: 400 })
    }

    const metadata = CreditImportMetadataSchema.safeParse({
      fileName: typeof file.name === 'string' ? file.name : undefined,
      periodStart: (form.get('periodStart') as string | null)?.trim() || undefined,
      periodEnd: (form.get('periodEnd') as string | null)?.trim() || undefined,
    })

    if (!metadata.success) {
      return NextResponse.json(
        { error: 'Invalid request', issues: metadata.error.issues },
        { status: 400 }
      )
    }

    const csvText = await file.text()

    const parseResult = safeParseCreditReportCsv(csvText)
    if (!parseResult.ok) {
      // The message describes the uploaded file's shape, not upstream state, so
      // it is safe to show and is what makes a bad upload actionable.
      return NextResponse.json({ error: parseResult.error }, { status: 400 })
    }
    const parsed = parseResult.data

    const record = {
      tenantId,
      importedAt: new Date().toISOString(),
      importedBy: session.user?.email ?? undefined,
      fileName: metadata.data.fileName,
      periodStart: metadata.data.periodStart,
      periodEnd: metadata.data.periodEnd,
      environments: parsed.environments,
      totals: parsed.totals,
      rowCount: parsed.rowCount,
      unmappedHeaders: parsed.unmappedHeaders,
    }

    await saveCreditImport(record)

    if (parsed.unmappedHeaders.length > 0) {
      // A drifted export silently dropping a column is exactly the failure this
      // warning exists to make visible.
      logger.warn(
        '[PAYG Credit Import] %d unmapped column(s) in the uploaded credit report',
        parsed.unmappedHeaders.length
      )
    }

    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: tenantId,
      details: {
        rowCount: parsed.rowCount,
        skippedRows: parsed.skippedRows,
        environmentCount: parsed.environments.length,
        unmappedHeaderCount: parsed.unmappedHeaders.length,
      },
    })

    return NextResponse.json({
      success: true,
      rowCount: parsed.rowCount,
      skippedRows: parsed.skippedRows,
      environmentCount: parsed.environments.length,
      totals: parsed.totals,
      environments: parsed.environments,
      unmappedHeaders: parsed.unmappedHeaders,
      missingFields: parsed.missingFields,
      importedAt: record.importedAt,
    })
  } catch (error) {
    await logSensitiveActionFailure({ ...auditBase, error })
    return toClientError(error, {
      fallback: 'Failed to import the credit report',
      logPrefix: 'PAYG Credit Import',
    })
  }
}
