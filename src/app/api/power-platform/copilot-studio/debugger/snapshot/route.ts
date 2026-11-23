import { NextRequest, NextResponse } from 'next/server'
import { requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess } from '@/lib/securityAudit'
import { buildDebugReport } from '@/lib/copilot-studio/debugger'
import {
  activitiesFromJson,
  MAX_SNAPSHOT_BYTES,
  parseSnapshotZip,
  SnapshotFormatError,
} from '@/lib/copilot-studio/debugger/snapshot'
import {
  boundTranscriptActivities,
  TranscriptActivitiesTooLargeError,
  type TranscriptActivity,
} from '@/lib/copilot-studio/transcriptActivityGrouping'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

const ZIP_TYPES = new Set(['application/zip', 'application/x-zip-compressed', 'application/octet-stream'])
const NO_STORE = { 'Cache-Control': 'no-store' }

class PayloadTooLargeError extends Error {
  readonly status = 413
  readonly clientDetail = `The file is larger than the ${MAX_SNAPSHOT_BYTES / (1024 * 1024)} MB limit.`
}

/** Reads the body without ever buffering more than the limit, even when Content-Length is absent or wrong. */
async function readBoundedBytes(req: NextRequest): Promise<Uint8Array> {
  if (Number(req.headers.get('content-length')) > MAX_SNAPSHOT_BYTES) {
    await req.body?.cancel()
    throw new PayloadTooLargeError()
  }
  if (!req.body) return new Uint8Array()
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_SNAPSHOT_BYTES) {
        await reader.cancel()
        throw new PayloadTooLargeError()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

/**
 * POST /api/power-platform/copilot-studio/debugger/snapshot
 *
 * Builds a debug report from a Copilot Studio test-pane snapshot ZIP
 * (`dialog.json` plus optional `botContent.yml`) or from pasted transcript
 * JSON. The upload is parsed in memory and is never stored; no tenant data is
 * read, so the caller can analyze a conversation from an environment Portal
 * 360 cannot reach.
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const contentType = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const isJson = contentType === 'application/json'
  if (!isJson && !ZIP_TYPES.has(contentType)) {
    await req.body?.cancel()
    return NextResponse.json(
      { error: 'Unsupported file type. Upload a snapshot .zip or a transcript .json file.' },
      { status: 415 },
    )
  }

  try {
    const bytes = await readBoundedBytes(req)
    if (bytes.byteLength === 0) {
      return NextResponse.json({ error: 'The uploaded file is empty.' }, { status: 400 })
    }

    let activities: unknown[]
    let components: Awaited<ReturnType<typeof parseSnapshotZip>>['components'] = []
    let warnings: string[] = []
    if (isJson) {
      let parsed: unknown
      try {
        parsed = JSON.parse(Buffer.from(bytes).toString('utf8'))
      } catch {
        throw new SnapshotFormatError('The file is not valid JSON.')
      }
      const list = activitiesFromJson(parsed)
      if (!list) throw new SnapshotFormatError('The JSON does not contain a list of transcript activities.')
      activities = list
    } else {
      const snapshot = await parseSnapshotZip(bytes)
      activities = snapshot.activities
      components = snapshot.components
      warnings = snapshot.warnings
    }

    const report = buildDebugReport(activities, {
      source: isJson ? 'upload' : 'snapshot',
      components,
      warnings,
    })
    const objects = activities.filter(
      (activity): activity is TranscriptActivity => !!activity && typeof activity === 'object' && !Array.isArray(activity),
    )
    let rawActivities: TranscriptActivity[] | null
    try {
      rawActivities = boundTranscriptActivities(objects)
    } catch (error) {
      if (!(error instanceof TranscriptActivitiesTooLargeError)) throw error
      rawActivities = null
    }

    // Uploaded transcripts contain end-user content, so record each analysis
    // (never the content itself), matching the Dataverse debug view.
    await logSensitiveActionSuccess({
      request: req,
      requirePersistence: true,
      session,
      operation: 'copilotStudio.snapshot.analyze',
      service: 'copilot-studio',
      targetType: isJson ? 'transcript-upload' : 'snapshot-upload',
      details: { resourceType: report.source, affectedCount: report.activityCount },
    })

    return NextResponse.json({ report, activities: rawActivities }, { headers: NO_STORE })
  } catch (error) {
    return toClientError(error, {
      fallback: 'The file could not be analyzed.',
      logPrefix: 'Agent Debugger snapshot',
    })
  }
}
