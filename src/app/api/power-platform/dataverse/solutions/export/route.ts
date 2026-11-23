import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseExportQuerySchema } from '@/lib/schemas/dataverseSolutions'
import { logSensitiveAction } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/export
 *
 * Exports a Power Platform solution asynchronously.
 *
 * Query parameters:
 * - instanceUrl: The Dataverse instance URL
 * - solutionName: Unique name of the solution to export
 * - managed: Boolean flag (true for managed, false for unmanaged)
 * - exportAutoNumberingSettings: Optional boolean (default: false)
 * - exportCalendarSettings: Optional boolean (default: false)
 * - exportCustomizationSettings: Optional boolean (default: false)
 * - exportEmailTrackingSettings: Optional boolean (default: false)
 * - exportGeneralSettings: Optional boolean (default: false)
 * - exportMarketingSettings: Optional boolean (default: false)
 * - exportOutlookSynchronizationSettings: Optional boolean (default: false)
 * - exportRelationshipRoles: Optional boolean (default: false)
 * - exportIsvConfig: Optional boolean (default: false)
 * - exportSales: Optional boolean (default: false)
 * - exportExternalApplications: Optional boolean (default: false)
 *
 * Returns:
 * - asyncOperationId: ID to monitor the export job
 * - exportJobId: ID to download the solution file once complete
 */
export const POST = withRouteTemplate(async ({ request, session }) => {
  try {
    const { searchParams } = new URL(request.url)
    const parsed = DataverseExportQuerySchema.safeParse(Object.fromEntries(searchParams))
    if (!parsed.success) {
      return Response.json({ error: 'Invalid solution export request', issues: parsed.error.issues }, { status: 400 })
    }

    const {
      instanceUrl,
      solutionName,
      managed,
      ...exportSettings
    } = parsed.data
    const accessToken = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')
    const exportRequest: Record<string, string | boolean> = {
      SolutionName: solutionName,
      Managed: managed,
    }
    for (const [name, enabled] of Object.entries(exportSettings)) {
      if (enabled) {
        exportRequest[name.charAt(0).toUpperCase() + name.slice(1)] = true
      }
    }

    const apiUrl = `${base}/api/data/v9.2/ExportSolutionAsync`
    const exportRes = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify(exportRequest),
    })

    if (!exportRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.solution.export',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'solution',
        targetId: solutionName,
        details: { action: 'ExportSolutionAsync', upstreamStatus: exportRes.status },
      })
      return Response.json({ error: 'Failed to initiate solution export' }, { status: exportRes.status })
    }

    const json = await exportRes.json().catch(() => ({})) as {
      AsyncOperationId?: string
      ExportJobId?: string
    }
    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.solution.export',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'solution',
      targetId: solutionName,
      details: { action: 'ExportSolutionAsync', upstreamStatus: exportRes.status },
    })
    return Response.json({
      asyncOperationId: json.AsyncOperationId,
      exportJobId: json.ExportJobId,
      solutionName,
      managed,
      instanceUrl,
      message: 'Solution export initiated successfully',
    })
  } catch (error) {
    console.error(
      '[Solution Export] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    throw error
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to initiate solution export',
})
