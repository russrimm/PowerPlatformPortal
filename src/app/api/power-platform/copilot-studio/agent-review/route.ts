import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission } from '@/lib/api-auth'
import { reviewSolutionZip } from '@/lib/copilot-studio/agent-review'
import { toClientError } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { CopilotStudioZipUploadSchema } from '@/lib/schemas/power-platform-writes'

export const runtime = 'nodejs'

// Next buffers at most 10 MB of a request body when proxy.ts runs and silently
// truncates the rest, so a larger upload would reach this handler as a corrupt
// ZIP. Stay below that cap with room for the multipart envelope.
const MAX_UPLOAD_BYTES = 9 * 1024 * 1024
const MAX_UPLOAD_MB = Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))

/**
 * POST /api/power-platform/copilot-studio/agent-review
 *
 * Reviews every agent in an exported Copilot Studio solution ZIP against ten
 * deterministic design anti-patterns. Runs entirely in-process: no Dataverse
 * calls, no AI Builder credits, and no dependency on the Copilot Agent Kit
 * being installed in the tenant.
 *
 * Body: multipart/form-data with a `file` field containing the .zip export.
 */
export async function POST(request: NextRequest) {
  // Verify authentication FIRST
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrfError = requireCsrf(request)
  if (csrfError) return csrfError

  const permissionError = requirePermission(session, 'portal.read')
  if (permissionError) return permissionError

  const contentLength = Number(request.headers.get('content-length') ?? 0)
  if (contentLength > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: 'Upload too large', details: `The solution export exceeds the ${MAX_UPLOAD_MB} MB limit.` },
      { status: 413 },
    )
  }

  try {
    const form = await request.formData()
    const parsedForm = CopilotStudioZipUploadSchema.safeParse({ file: form.get('file') })
    if (!parsedForm.success) return invalidBodyResponse(parsedForm.error)
    const { file } = parsedForm.data

    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: 'Upload too large', details: `The solution export exceeds the ${MAX_UPLOAD_MB} MB limit.` },
        { status: 413 },
      )
    }

    if (file.size === 0) {
      return NextResponse.json({ error: 'The uploaded file is empty.' }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const result = await reviewSolutionZip(buffer, file.name || 'solution.zip')

    return NextResponse.json(result)
  } catch (error) {
    return toClientError(error, {
      fallback: 'Could not review the solution export.',
      logPrefix: 'Agent Review',
      status: 422,
    })
  }
}
