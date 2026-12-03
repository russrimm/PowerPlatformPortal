import { getClientCsrfToken } from '@/lib/clientCsrf'
import {
  MODERN_AGENT_API, OperationSchema, POLL_DEFAULT_SECONDS, POLL_GIVE_UP_MS, POLL_MAX_SECONDS, POLL_MIN_SECONDS,
  type CreateStartedResponse, type ImportStatusResponse, type ModernAgentOperation, type ValidateResponse,
} from './modern-agent-create-contracts'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'

/**
 * Browser-side calls for "Create automatically": the dry run, the create
 * request, and the bounded follow-up of a running import. Kept out of the
 * React component so the polling rules can be tested on their own.
 */

export type ApiResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; status: number; body: unknown; retryAfterSeconds: number | null; network: boolean }

export async function postModernAgent(url: string, payload: unknown, signal?: AbortSignal): Promise<ApiResult> {
  const csrf = await getClientCsrfToken()
  if (!csrf) {
    return { ok: false, status: 0, body: { error: 'The security token is unavailable. Reload the page and try again. Nothing was sent.' }, retryAfterSeconds: null, network: false }
  }
  try {
    const response = await fetch(url, {
      method: 'POST', signal, cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify(payload),
    })
    const body: unknown = await response.json().catch(() => null)
    if (response.ok) return { ok: true, status: response.status, body }
    const header = Number(response.headers.get('Retry-After'))
    return { ok: false, status: response.status, body, retryAfterSeconds: Number.isFinite(header) && header > 0 ? header : null, network: false }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    return { ok: false, status: 0, body: null, retryAfterSeconds: null, network: true }
  }
}

export const runModernAgentChecks = (request: ModernAgentRequest, signal?: AbortSignal) =>
  postModernAgent(MODERN_AGENT_API.validate, { request }, signal)

export const startModernAgentCreate = (request: ModernAgentRequest, fingerprint: string, signal?: AbortSignal) =>
  postModernAgent(MODERN_AGENT_API.create, { request, fingerprint, confirm: true }, signal)

export const requestModernAgentDraft = (input: { displayName: string; purpose: string; preset: string }, signal?: AbortSignal) =>
  postModernAgent(MODERN_AGENT_API.draft, input, signal)

export const asValidateResponse = (body: unknown): ValidateResponse | null => {
  const value = body as Partial<ValidateResponse> | null
  return value && typeof value.ok === 'boolean' && typeof value.fingerprint === 'string' && Array.isArray(value.checks) ? (value as ValidateResponse) : null
}

export const asCreateStarted = (body: unknown): CreateStartedResponse | null => {
  const value = body as { state?: string; operation?: unknown } | null
  const operation = OperationSchema.safeParse(value?.operation)
  return value?.state === 'running' && operation.success ? (body as CreateStartedResponse) : null
}

/** The wait before the next poll: the provider's hint when present, otherwise a gentle backoff, never outside 3-30 seconds. */
export function nextPollDelayMs(hintSeconds: number | null | undefined, attempt: number): number {
  const backoff = Math.min(POLL_MAX_SECONDS, POLL_DEFAULT_SECONDS + Math.floor(attempt / 3) * 2)
  const seconds = Math.max(hintSeconds ?? 0, backoff)
  return Math.min(POLL_MAX_SECONDS, Math.max(POLL_MIN_SECONDS, seconds)) * 1000
}

const STORAGE_KEY = 'portal360:modern-agent:operation'

/** Only identifiers are kept: no names, instructions, tokens, or tenant data. */
export function saveOperation(operation: ModernAgentOperation): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(operation))
  } catch {
    // Storage can be unavailable; the import still completes, it just cannot be resumed after a refresh.
  }
}

export function loadOperation(): ModernAgentOperation | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    const parsed = raw ? OperationSchema.safeParse(JSON.parse(raw)) : null
    return parsed?.success ? parsed.data : null
  } catch {
    return null
  }
}

export function clearOperation(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing to clear.
  }
}

export interface FollowCallbacks {
  onRunning(progress: number | null): void
  onSucceeded(agent: Extract<ImportStatusResponse, { state: 'succeeded' }>['agent']): void
  onFailed(message: string): void
  /** A request failed in a way the person should see (sign-in, permission, repeated errors). */
  onProblem(result: Extract<ApiResult, { ok: false }>): void
  /** Polling stopped after the time limit; the import may still be running. */
  onStalled(): void
}

export interface FollowOptions {
  giveUpMs?: number
  now?: () => number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /** Consecutive transient failures tolerated before the person is told. */
  maxTransient?: number
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>(resolve => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })

const TRANSIENT = new Set([429, 502, 503, 504])

/**
 * Follows a running import until it finishes, the time limit passes, or the
 * signal aborts. Each wait honors the server's Retry-After hint. It reads
 * only; it can never submit another import.
 */
export async function followModernAgentImport(
  operation: ModernAgentOperation,
  callbacks: FollowCallbacks,
  signal: AbortSignal,
  options: FollowOptions = {},
): Promise<void> {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? defaultSleep
  const giveUpAt = now() + (options.giveUpMs ?? POLL_GIVE_UP_MS)
  const maxTransient = options.maxTransient ?? 5
  let attempt = 0
  let transient = 0
  // Yields first so callers can start this from an effect without a synchronous state update.
  await Promise.resolve()
  if (!signal.aborted) callbacks.onRunning(null)
  while (!signal.aborted) {
    let result: ApiResult
    try {
      result = await postModernAgent(MODERN_AGENT_API.status, { operation }, signal)
    } catch {
      return
    }
    if (signal.aborted) return
    let hint: number | null = null
    if (result.ok) {
      transient = 0
      const body = result.body as ImportStatusResponse | null
      if (body?.state === 'succeeded') return callbacks.onSucceeded(body.agent)
      if (body?.state === 'failed') return callbacks.onFailed(body.message)
      if (body?.state !== 'running') return callbacks.onProblem({ ok: false, status: 502, body: null, retryAfterSeconds: null, network: false })
      callbacks.onRunning(body.progress)
      hint = body.retryAfterSeconds
    } else if (TRANSIENT.has(result.status) || result.network) {
      transient += 1
      if (transient > maxTransient) return callbacks.onProblem(result)
      hint = result.retryAfterSeconds
    } else {
      return callbacks.onProblem(result)
    }
    if (now() >= giveUpAt) return callbacks.onStalled()
    await sleep(nextPollDelayMs(hint, attempt), signal)
    attempt += 1
  }
}
