import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseExportDownloadQuerySchema } from '@/lib/schemas/dataverseSolutions'
import { logSensitiveAction } from '@/lib/securityAudit'

/**
 * GET /api/power-platform/dataverse/solutions/export/download
 *
 * Downloads the exported solution file after the async operation completes.
 *
 * Query parameters:
 * - instanceUrl: The Dataverse instance URL
 * - exportJobId: The export job ID from the export request
 * - solutionName: The solution name (used for filename)
 * - managed: Boolean flag (used for filename)
 *
 * Returns:
 * - downloadUrl: A data URL containing the base64-encoded solution file
 * - filename: Suggested filename for the download
 * - size: File size in bytes
 */
export const GET = withRouteTemplate(async ({ request, session }) => {
  try {
    const { searchParams } = new URL(request.url)
    const parsed = DataverseExportDownloadQuerySchema.safeParse(Object.fromEntries(searchParams))
    if (!parsed.success) {
      return Response.json({ error: 'Invalid solution download request', issues: parsed.error.issues }, { status: 400 })
    }

    const { instanceUrl, exportJobId, solutionName, managed } = parsed.data
    const accessToken = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')
    const apiUrl = `${base}/api/data/v9.2/DownloadSolutionExportData`
    const downloadRes = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify({ ExportJobId: exportJobId }),
    })

    if (!downloadRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.solution.export.download',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'solution-export',
        targetId: exportJobId,
        details: { action: 'DownloadSolutionExportData', upstreamStatus: downloadRes.status },
      })
      return Response.json({ error: 'Failed to download solution file' }, { status: downloadRes.status })
    }

    const json = await downloadRes.json().catch(() => ({})) as { ExportSolutionFile?: string }
    const solutionFileData = json.ExportSolutionFile

    if (!solutionFileData) {
      return Response.json({ error: 'No solution file data returned' }, { status: 502 })
    }

    const suffix = managed ? '_managed' : ''
    const filename = `${solutionName}${suffix}.zip`
    const approximateSize = Math.floor((solutionFileData.length * 3) / 4)

    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.solution.export.download',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'solution-export',
      targetId: exportJobId,
      details: { action: 'DownloadSolutionExportData', upstreamStatus: downloadRes.status },
    })
    return Response.json({
      solutionFileData,
      filename,
      size: approximateSize,
      contentType: 'application/zip',
      message: 'Solution file downloaded successfully',
    })
  } catch (error) {
    console.error(
      '[Solution Export Download] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    throw error
  }
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to download solution file',
})
