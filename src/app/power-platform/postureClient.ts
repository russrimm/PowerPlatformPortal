import { resolveAccessState } from '@/lib/accessState'
import { readFailureBody } from '@/lib/readFailureBody'
import {
  POSTURE_SIGNALS,
  POSTURE_SIGNAL_LABELS,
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
 */
export async function fetchPostureSignal(signal: PostureSignal, abort: AbortSignal): Promise<PostureFetchResult | null> {
  try {
    const response = await fetch(`${BASE}/${signal}`, { cache: 'no-store', signal: abort })
    if (!response.ok) {
      const body = await readFailureBody(response)
      if (abort.aborted) return null
      // Only the server's own signals decide the cause; any other failure keeps the generic message.
      const access = resolveAccessState(
        { status: response.status, body },
        { subject: POSTURE_SIGNAL_LABELS[signal].toLowerCase(), canRetry: true },
      )
      return { ok: false, access }
    }
    const body: unknown = await response.json()
    if (abort.aborted) return null
    if (!isTileResponse(body, signal)) return { ok: false, access: null }
    return { ok: true, tile: body.tile, generatedAt: body.generatedAt }
  } catch {
    return abort.aborted ? null : { ok: false, access: null }
  }
}

/** Starts every check at once and reports each one the moment it answers. */
export async function loadPostureSignals(options: {
  signal: AbortSignal
  onResult: (signal: PostureSignal, result: PostureFetchResult) => void
}): Promise<void> {
  const { signal: abort, onResult } = options
  await Promise.all(POSTURE_SIGNALS.map(async signal => {
    const result = await fetchPostureSignal(signal, abort)
    if (result && !abort.aborted) onResult(signal, result)
  }))
}
