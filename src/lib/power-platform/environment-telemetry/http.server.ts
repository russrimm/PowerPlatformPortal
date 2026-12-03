import 'server-only'

/**
 * Bounded read-only JSON requests for the Environment telemetry reads that go
 * beyond Azure (Power Automate, the Power Platform inventory, Copilot Studio).
 *
 * Every request has a hard timeout and a response-size cap. Callers get a status
 * and, for an error response, only a short upstream error code: never the body,
 * which for the Copilot Studio and Power Automate APIs can echo tenant data.
 */

export type HttpFailure = 'timeout' | 'network' | 'too_large' | 'invalid_json'

export type JsonResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; code: string | null; failure?: undefined }
  | { ok: false; status: null; code: null; failure: HttpFailure }

export interface JsonRequest {
  url: string
  method?: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
  timeoutMs: number
  /** Largest response body accepted, in bytes. */
  maxBytes: number
}

/** Error responses are only mined for a short code, so reading more than this is never useful. */
const ERROR_BODY_LIMIT = 64 * 1024

async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      // Do not wait on the cancellation: the result is already decided.
      void reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

/** A short, safe error code from an error body (an AADSTS code, or `error.code`), else null. */
export function errorCodeFrom(text: string): string | null {
  const entra = /\bAADSTS\d{4,6}\b/.exec(text)?.[0]
  if (entra) return entra
  try {
    const body = JSON.parse(text) as { error?: unknown; code?: unknown }
    const nested = (body?.error as { code?: unknown } | null | undefined)?.code
    const candidate = typeof nested === 'string' ? nested : typeof body?.error === 'string' ? body.error : body?.code
    return typeof candidate === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(candidate) ? candidate : null
  } catch {
    return null
  }
}

export async function requestJson<T = unknown>(request: JsonRequest): Promise<JsonResult<T>> {
  try {
    const response = await fetch(request.url, {
      method: request.method ?? 'GET',
      headers: request.headers,
      body: request.body,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(request.timeoutMs),
    })
    if (!response.ok) {
      const text = await readCapped(response, ERROR_BODY_LIMIT)
      return { ok: false, status: response.status, code: text ? errorCodeFrom(text) : null }
    }
    const text = await readCapped(response, request.maxBytes)
    if (text === null) return { ok: false, status: null, code: null, failure: 'too_large' }
    if (!text.trim()) return { ok: true, status: response.status, data: undefined as T }
    try {
      return { ok: true, status: response.status, data: JSON.parse(text) as T }
    } catch {
      return { ok: false, status: null, code: null, failure: 'invalid_json' }
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    return { ok: false, status: null, code: null, failure: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network' }
  }
}

/** A deadline shared by the reads of one request, so a slow upstream cannot hold the route open. */
export function createBudget(totalMs: number) {
  const end = Date.now() + totalMs
  return { expired: () => Date.now() >= end, remainingMs: () => Math.max(0, end - Date.now()) }
}

export type Budget = ReturnType<typeof createBudget>

/** Counts failures by `status|code` and logs each distinct pair once, so a fan-out logs a summary, not a line per call. */
export function createFailureLog(prefix: string) {
  const counts = new Map<string, number>()
  return {
    record(result: { status: number | null; code: string | null; failure?: HttpFailure }) {
      const key = `${result.status ?? result.failure ?? 'error'}|${result.code ?? '-'}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    },
    flush() {
      for (const [key, count] of counts) {
        const [status, code] = key.split('|')
        console.warn(`${prefix} status=${status} code=${code} count=${count}`)
      }
    },
  }
}
