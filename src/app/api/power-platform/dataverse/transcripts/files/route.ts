import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { loadTranscriptRowForAgent } from '@/lib/copilot-studio/debugger/dataverse'
import {
  attachmentContentDisposition,
  checkLinkedFileUrl,
  MAX_ATTACHMENTS_PER_ACTIVITY,
  MAX_TRANSCRIPT_FILE_BYTES,
  resolveTranscriptFile,
  unavailableFileMessage,
  type TranscriptFileAttachment,
} from '@/lib/copilot-studio/transcriptFiles'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { GuidSchema } from '@/lib/schemas/primitives'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { dataverseUrlSchema, normalizeDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const MAX_REDIRECTS = 3
const LINKED_FETCH_TIMEOUT_MS = 45_000

const indexSchema = (max: number) =>
  z.string().regex(/^\d{1,6}$/, 'Expected a non-negative integer').transform(Number).pipe(z.number().int().min(0).max(max))

const QuerySchema = z
  .object({
    instanceUrl: dataverseUrlSchema,
    botId: GuidSchema,
    transcriptId: GuidSchema,
    activityIndex: indexSchema(100_000),
    attachmentIndex: indexSchema(MAX_ATTACHMENTS_PER_ACTIVITY - 1),
    /** Guards against serving a different activity if the row was rewritten. */
    activityId: z.string().min(1).max(256).optional(),
  })
  .strict()

type Query = z.infer<typeof QuerySchema>

/** Carries the upstream status to the audit record without echoing a body. */
class LinkedFileError extends Error {
  constructor(readonly code: 'upstream' | 'redirect' | 'too-large' | 'network', readonly statusCode?: number) {
    super(`Linked file download failed (${code})`)
  }
}

function fileHeaders(file: TranscriptFileAttachment, length?: number): HeadersInit {
  // Always an opaque download: transferred files are untrusted and must never
  // render or execute on the portal origin.
  return {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': attachmentContentDisposition(file.fileName),
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'X-Download-Options': 'noopen',
    ...NO_STORE,
    ...(length !== undefined ? { 'Content-Length': String(length) } : {}),
  }
}

function auditTarget(query: Query, file: TranscriptFileAttachment) {
  return {
    service: 'dataverse',
    operation: 'copilotStudio.transcript.file.download',
    targetType: 'conversationtranscript',
    targetId: `${query.transcriptId}/activities/${file.activityIndex}/attachments/${file.attachmentIndex}`,
  }
}

/**
 * Fetches a linked file without any credentials, re-validating every redirect
 * against the attachment host allowlist, and reads at most the size limit.
 * The whole bounded body is read before anything is audited or returned, so a
 * recorded success always means the complete file was obtained. Every failure,
 * including network errors and timeouts, surfaces as a `LinkedFileError`.
 */
async function downloadLinkedFile(start: URL, signal: AbortSignal): Promise<{ bytes: Uint8Array<ArrayBuffer>; status: number }> {
  try {
    const response = await fetchLinkedFile(start, signal)
    const bytes = await readBounded(response.body as ReadableStream<Uint8Array>)
    return { bytes, status: response.status }
  } catch (error) {
    if (error instanceof LinkedFileError) throw error
    throw new LinkedFileError('network')
  }
}

async function fetchLinkedFile(start: URL, signal: AbortSignal): Promise<Response> {
  let url = start
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: '*/*' },
      redirect: 'manual',
      cache: 'no-store',
      signal,
    })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      let next: ReturnType<typeof checkLinkedFileUrl> | null = null
      if (location) {
        try {
          next = checkLinkedFileUrl(new URL(location, url).toString())
        } catch {
          next = null
        }
      }
      if (!next?.ok) throw new LinkedFileError('redirect', response.status)
      url = next.url
      continue
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new LinkedFileError('upstream', response.status)
    }
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > MAX_TRANSCRIPT_FILE_BYTES) {
      await response.body.cancel()
      throw new LinkedFileError('too-large', response.status)
    }
    return response
  }
  throw new LinkedFileError('redirect')
}

async function readBounded(body: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > MAX_TRANSCRIPT_FILE_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new LinkedFileError('too-large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function linkedFailureMessage(error: LinkedFileError): string {
  if (error.code === 'too-large') return unavailableFileMessage('too-large')
  if (error.code === 'redirect') {
    return 'The file source redirected to a host the portal does not download from. Review it in the original channel.'
  }
  if (error.code === 'network') {
    return 'The file source could not be reached or did not respond in time. Try again later.'
  }
  return 'The file is no longer available from its source. Links recorded by channels such as Teams expire, and some sources require the original channel\'s authorization.'
}

/**
 * GET /api/power-platform/dataverse/transcripts/files
 *
 * Downloads one file sent or received in a Copilot Studio conversation so an
 * administrator can review it. The transcript is reread from Dataverse with
 * the caller's delegated token on every request, so Dataverse security roles
 * decide access. Embedded files are decoded from the transcript; linked files
 * are fetched without credentials from approved attachment hosts only. Every
 * served file is recorded in the audit log before its content is returned.
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const parsed = QuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid file download request', details: parsed.error.flatten().fieldErrors },
      { status: 400, headers: NO_STORE },
    )
  }
  const query = parsed.data
  const instanceUrl = normalizeDataverseUrl(query.instanceUrl)
  if (!instanceUrl) return NextResponse.json({ error: 'Invalid file download request' }, { status: 400, headers: NO_STORE })

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json(
        { error: 'Could not get access to this Dataverse environment. Try again, or sign out and back in.' },
        { status: 502, headers: NO_STORE },
      )
    }

    const transcript = await loadTranscriptRowForAgent(instanceUrl, query.botId, query.transcriptId, token)
    if (!transcript) {
      return NextResponse.json({ error: 'Transcript not found for this agent.' }, { status: 404, headers: NO_STORE })
    }

    const resolved = resolveTranscriptFile(transcript.activities, query.activityIndex, query.attachmentIndex)
    if (!resolved) {
      return NextResponse.json(
        { error: 'No file is recorded at this position in the transcript.' },
        { status: 404, headers: NO_STORE },
      )
    }
    if (query.activityId !== undefined && resolved.file.activityId !== query.activityId) {
      return NextResponse.json(
        { error: 'The transcript changed after it was opened. Reopen the conversation and try again.' },
        { status: 409, headers: NO_STORE },
      )
    }
    if (resolved.kind === 'unavailable') {
      const reason = resolved.file.unavailableReason ?? 'unsupported-link'
      return NextResponse.json({ error: unavailableFileMessage(reason), reason }, { status: 422, headers: NO_STORE })
    }

    const audit = { request, session, requirePersistence: true, ...auditTarget(query, resolved.file) }
    const details = { resourceType: 'bot', resourceId: query.botId, action: resolved.kind }

    if (resolved.kind === 'embedded') {
      // Headers are built before the audit so a header failure cannot leave a
      // persisted success for a file that was never served.
      const headers = fileHeaders(resolved.file, resolved.bytes.byteLength)
      await logSensitiveActionSuccess({ ...audit, details })
      return new Response(resolved.bytes, { status: 200, headers })
    }

    let linked: { bytes: Uint8Array<ArrayBuffer>; status: number }
    try {
      linked = await downloadLinkedFile(
        resolved.url,
        AbortSignal.any([request.signal, AbortSignal.timeout(LINKED_FETCH_TIMEOUT_MS)]),
      )
    } catch (error) {
      const failure = error instanceof LinkedFileError ? error : new LinkedFileError('network')
      await logSensitiveActionFailure({
        ...audit,
        requirePersistence: false,
        error: failure,
        details: { ...details, upstreamStatus: failure.statusCode },
      })
      return NextResponse.json(
        { error: linkedFailureMessage(failure), ...(failure.statusCode ? { upstreamStatus: failure.statusCode } : {}) },
        { status: 502, headers: NO_STORE },
      )
    }

    const headers = fileHeaders(resolved.file, linked.bytes.byteLength)
    await logSensitiveActionSuccess({ ...audit, details: { ...details, upstreamStatus: linked.status } })
    return new Response(linked.bytes, { status: 200, headers })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Could not download this file from the conversation.',
      logPrefix: 'Transcript file download',
    })
  }
}
