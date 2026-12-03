import { resolveAccessState } from '@/lib/accessState'
import { readFailureBody } from '@/lib/readFailureBody'
import {
  POSTURE_SIGNALS,
  POSTURE_SIGNAL_LABELS,
  type PostureFailure,
  type PostureFetchResult,
  type PostureSignal,
  type PostureSignalResponse,
} from '@/lib/power-platform/posture'

const BASE = '/api/power-platform/posture'

function isTileResponse(value: unknown, signal: PostureSignal): value is PostureSignalResponse {
  if (!value || typeof value !== 'object') return false
  const { signal: answered, generatedAt, tile } = value as Record<string, unknown>
  return answered === signal
    && typeof generatedAt === 'string'
    && !!tile && typeof tile === 'object' && typeof (tile as { status?: unknown }).status === 'string'
}

/**
 * Asks for one check. `null` means the request was aborted and the caller should
 * ignore it. A failed request is returned as a failure, never as an empty tile.
 * A failure names an access cause only when the server's own signals did; otherwise
 * it says whether the portal answered with an error or could not be reached.
 */
export async function fetchPostureSignal(signal: PostureSignal, abort: AbortSignal): Promise<PostureFetchResult | null> {
  const failed = (failure: PostureFailure): PostureFetchResult | null => (abort.aborted ? null : { ok: false, failure })
  let response: Response
  try {
    response = await fetch(`${BASE}/${signal}`, { cache: 'no-store', signal: abort })
  } catch {
    return failed({ kind: 'network' })
  }

  if (!response.ok) {
    const body = await readFailureBody(response)
    if (abort.aborted) return null
    const access = resolveAccessState(
      { status: response.status, body },
      { subject: POSTURE_SIGNAL_LABELS[signal].toLowerCase(), canRetry: true },
    )
    return { ok: false, failure: access ? { kind: 'access', access } : { kind: 'portal' } }
  }

  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    // Text the portal sent that is not JSON is the portal's fault; a body cut off mid-read is the connection's.
    return failed({ kind: error instanceof SyntaxError ? 'portal' : 'network' })
  }
  if (abort.aborted) return null
  if (!isTileResponse(body, signal)) return failed({ kind: 'portal' })
  return { ok: true, tile: body.tile, generatedAt: body.generatedAt }
}

/** Starts the requested checks at once (every check by default) and reports each one the moment it answers. */
export async function loadPostureSignals(options: {
  signal: AbortSignal
  signals?: readonly PostureSignal[]
  onResult: (signal: PostureSignal, result: PostureFetchResult) => void
}): Promise<void> {
  const { signal: abort, signals = POSTURE_SIGNALS, onResult } = options
  await Promise.all(signals.map(async signal => {
    const result = await fetchPostureSignal(signal, abort)
    if (result && !abort.aborted) onResult(signal, result)
  }))
}
