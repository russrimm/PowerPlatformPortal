import { NextRequest, NextResponse } from 'next/server'
import { UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { analyzeSolutionArchive } from '@/lib/power-platform/solution-analysis'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { ZipUploadFormSchema } from '@/lib/schemas/power-platform-writes'

export const runtime = 'nodejs'
export const maxDuration = 300

/** Solution exports above this are rejected before the body is read. */
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
const MAX_UPLOAD_MB = Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))

/**
 * `POST /api/power-platform/solutions/analyze/upload`
 *
 * Analyzes a user-supplied solution export. Produces the same
 * {@link import('@/lib/power-platform/solution-analysis').SolutionAnalysisResponse}
 * as the Dataverse route, so a solution exported by hand and one exported
 * through the portal are reported identically.
 *
 * Body: `multipart/form-data` with a `file` field containing the `.zip`.
 */
export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const permissionError = requirePermission(session, 'portal.read')
  if (permissionError) return permissionError

  // Checked before reading the body so an oversized upload is rejected early.
  const contentLength = Number(request.headers.get('content-length') ?? 0)
  if (contentLength > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { success: false, error: `The solution export exceeds the ${MAX_UPLOAD_MB} MB limit.` },
      { status: 413 },
    )
  }

  let file: File
  try {
    const form = await request.formData()
    const parsedForm = ZipUploadFormSchema.safeParse({ file: form.get('file') })
    if (!parsedForm.success) return invalidBodyResponse(parsedForm.error)
    file = parsedForm.data.file
  } catch (error) {
    console.error('[Solution Upload] Could not read the upload:', error)
    return NextResponse.json(
      { success: false, error: 'The upload could not be read. Retry the request.' },
      { status: 400 },
    )
  }

  if (file.size === 0) {
    return NextResponse.json({ success: false, error: 'The uploaded file is empty.' }, { status: 400 })
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { success: false, error: `The solution export exceeds the ${MAX_UPLOAD_MB} MB limit.` },
      { status: 413 },
    )
  }

  const fileName = file.name || 'solution.zip'
  if (!fileName.toLowerCase().endsWith('.zip')) {
    return NextResponse.json(
      { success: false, error: 'Upload a solution export with a .zip extension.' },
      { status: 400 },
    )
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer())
    logger.debug('[Solution Upload] Analyzing %s (%s MB)', fileName, (buffer.length / 1024 / 1024).toFixed(2))

    const result = await analyzeSolutionArchive(buffer, { source: 'upload', fileName })

    return NextResponse.json({
      ...result,
      metadata: {
        ...result.metadata,
        // Flattened to match the Dataverse route's metadata shape.
        solutionName: result.metadata.manifest.uniqueName ?? fileName.replace(/\.zip$/i, ''),
        solutionDisplayName: result.metadata.manifest.displayName ?? fileName,
        managed: result.metadata.manifest.managed,
        version: result.metadata.manifest.version,
        publisher: result.metadata.manifest.publisher,
        filename: fileName,
        size: buffer.length,
      },
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'The solution export could not be analyzed.',
      logPrefix: 'Solution Upload',
      extra: { success: false },
      status: 422,
    })
  }
}
