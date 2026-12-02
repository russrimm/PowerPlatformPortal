import type { StorageReason, StorageStatus } from './types'

/**
 * Pure mapping from an arbitrary thrown value to a closed status and reason.
 *
 * Upstream errors can embed connection strings, host names, IP addresses,
 * account keys, token fragments, tenant IDs and file paths. This module reads
 * only an error's `name`, a numeric status, a short `code`, and the first word
 * of a Redis reply; it returns codes from a fixed list and never returns,
 * logs or forwards message text.
 */

export interface ClassifiedError {
  status: StorageStatus
  reason: StorageReason
}

export interface ClassifyOptions {
  /** What an HTTP 404 means for the resource being read. */
  notFound?: StorageReason
  /** `file` maps permission errors to the directory instead of a service login. */
  target?: 'service' | 'file'
}

/** Slower than this and a working backend is reported as degraded. */
export const SLOW_RESPONSE_MS = 2_000

const STATUS_RANK: Record<StorageStatus, number> = {
  unreachable: 5,
  unauthorized: 4,
  misconfigured: 3,
  degraded: 2,
  'not-configured': 1,
  ok: 0,
}

export function worstStatus(statuses: readonly StorageStatus[]): StorageStatus {
  let worst: StorageStatus = 'ok'
  for (const status of statuses) if (STATUS_RANK[status] > STATUS_RANK[worst]) worst = status
  return worst
}

export function classifyLatency(latencyMs: number): 'ok' | 'degraded' {
  return latencyMs >= SLOW_RESPONSE_MS ? 'degraded' : 'ok'
}

const NETWORK_CODES: Record<string, ClassifiedError> = {
  ECONNREFUSED: { status: 'unreachable', reason: 'connect_failed' },
  ECONNRESET: { status: 'unreachable', reason: 'connect_failed' },
  ECONNABORTED: { status: 'unreachable', reason: 'timeout' },
  EPIPE: { status: 'unreachable', reason: 'connect_failed' },
  EHOSTUNREACH: { status: 'unreachable', reason: 'connect_failed' },
  ENETUNREACH: { status: 'unreachable', reason: 'connect_failed' },
  ENOTCONN: { status: 'unreachable', reason: 'connect_failed' },
  ETIMEDOUT: { status: 'unreachable', reason: 'timeout' },
  ESOCKETTIMEDOUT: { status: 'unreachable', reason: 'timeout' },
  ENOTFOUND: { status: 'unreachable', reason: 'dns_failure' },
  EAI_AGAIN: { status: 'unreachable', reason: 'dns_failure' },
}

const TLS_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])

const FILE_PERMISSION_CODES = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EISDIR'])

const NAME_RULES: Record<string, ClassifiedError> = {
  ConnectionTimeoutError: { status: 'unreachable', reason: 'timeout' },
  TimeoutError: { status: 'unreachable', reason: 'timeout' },
  AbortError: { status: 'unreachable', reason: 'timeout' },
  SocketClosedUnexpectedlyError: { status: 'unreachable', reason: 'connection_lost' },
  ClientClosedError: { status: 'unreachable', reason: 'connection_lost' },
  ClientOfflineError: { status: 'unreachable', reason: 'connection_lost' },
  ReconnectStrategyError: { status: 'unreachable', reason: 'connection_lost' },
  CredentialUnavailableError: { status: 'unauthorized', reason: 'credential_unavailable' },
  AuthenticationRequiredError: { status: 'unauthorized', reason: 'credential_unavailable' },
  AggregateAuthenticationError: { status: 'unauthorized', reason: 'credential_unavailable' },
  AuthenticationError: { status: 'unauthorized', reason: 'auth_failed' },
}

// Only the first word of a Redis error reply is read, to pick a category.
const REDIS_REPLY_RULES: Record<string, ClassifiedError> = {
  WRONGPASS: { status: 'unauthorized', reason: 'auth_failed' },
  NOAUTH: { status: 'unauthorized', reason: 'auth_failed' },
  NOPERM: { status: 'unauthorized', reason: 'write_denied' },
  READONLY: { status: 'degraded', reason: 'write_denied' },
  LOADING: { status: 'degraded', reason: 'service_unavailable' },
  MISCONF: { status: 'degraded', reason: 'service_unavailable' },
  OOM: { status: 'degraded', reason: 'service_unavailable' },
}

function readString(source: object, key: string): string | undefined {
  const value = (source as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : undefined
}

function readStatusNumber(source: object): number | undefined {
  for (const key of ['code', 'statusCode', 'status']) {
    const value = (source as Record<string, unknown>)[key]
    if (typeof value === 'number' && Number.isInteger(value)) return value
  }
  return undefined
}

function classifyHttpStatus(status: number, options: ClassifyOptions): ClassifiedError | null {
  if (status === 401) return { status: 'unauthorized', reason: 'auth_failed' }
  if (status === 403) return { status: 'unauthorized', reason: 'forbidden' }
  if (status === 404) return { status: 'misconfigured', reason: options.notFound ?? 'database_not_found' }
  if (status === 408) return { status: 'unreachable', reason: 'timeout' }
  if (status === 429) return { status: 'degraded', reason: 'throttled' }
  if (status >= 500 && status <= 599) return { status: 'unreachable', reason: 'service_unavailable' }
  return null
}

export function classifyBackendError(error: unknown, options: ClassifyOptions = {}): ClassifiedError {
  if (typeof error !== 'object' || error === null) return { status: 'degraded', reason: 'unexpected_error' }

  const code = readString(error, 'code')
  if (options.target === 'file' && code) {
    if (FILE_PERMISSION_CODES.has(code)) return { status: 'unauthorized', reason: 'directory_not_writable' }
    if (code === 'ENOSPC') return { status: 'degraded', reason: 'directory_not_writable' }
  }

  const numeric = readStatusNumber(error)
  if (numeric !== undefined) {
    const mapped = classifyHttpStatus(numeric, options)
    if (mapped) return mapped
  }

  if (code) {
    if (NETWORK_CODES[code]) return NETWORK_CODES[code]
    if (TLS_CODES.has(code) || code.startsWith('ERR_TLS_')) return { status: 'unreachable', reason: 'tls_failure' }
  }

  const name = readString(error, 'name')
  if (name === 'ErrorReply') {
    const message = readString(error, 'message') ?? ''
    const firstWord = message.trimStart().split(/\s+/, 1)[0]?.toUpperCase() ?? ''
    const rule = REDIS_REPLY_RULES[firstWord]
    if (rule) return rule
    if (firstWord === 'ERR' && /^ERR\s+(invalid password|AUTH\b)/i.test(message.trimStart())) {
      return { status: 'unauthorized', reason: 'auth_failed' }
    }
    return { status: 'degraded', reason: 'unexpected_error' }
  }
  if (name && NAME_RULES[name]) return NAME_RULES[name]

  return { status: 'degraded', reason: 'unexpected_error' }
}
