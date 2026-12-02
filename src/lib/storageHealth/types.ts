/**
 * Shared types for storage durability and health.
 *
 * Safe for client and server code. Everything here is a closed vocabulary: a
 * report carries a status and a reason code from these lists, never upstream
 * error text, so a response cannot leak a connection string, host name, key,
 * token, tenant ID or file path.
 */

export const STORAGE_STATUSES = [
  'ok',
  'degraded',
  'unreachable',
  'unauthorized',
  'misconfigured',
  'not-configured',
] as const
export type StorageStatus = (typeof STORAGE_STATUSES)[number]

/** Short, safe explanation codes. `REASON_TEXT` in `reasons.ts` holds the wording. */
export const STORAGE_REASONS = [
  'ok',
  'slow_response',
  'not_configured',
  'disabled_in_development',
  'required_but_not_configured',
  'entra_flag_missing',
  'invalid_endpoint',
  'invalid_url',
  'connect_failed',
  'connection_lost',
  'timeout',
  'dns_failure',
  'tls_failure',
  'auth_failed',
  'credential_unavailable',
  'forbidden',
  'write_denied',
  'data_read_denied',
  'database_not_found',
  'container_not_found',
  'throttled',
  'service_unavailable',
  'canary_failed',
  'backend_unavailable',
  'ephemeral_location',
  'directory_not_writable',
  'store_file_invalid',
  'store_file_unreadable',
  'unexpected_error',
] as const
export type StorageReason = (typeof STORAGE_REASONS)[number]

export type BackendId = 'redis' | 'cosmos' | 'app-data' | 'storage-history'

export interface BackendDetail {
  /** A logical name such as `audit`, never a configured resource name. */
  name: string
  status: StorageStatus
  reason: StorageReason
}

export interface BackendHealth {
  id: BackendId
  label: string
  status: StorageStatus
  reason: StorageReason
  /** Round trip for the whole probe, or null when nothing was attempted. */
  latencyMs: number | null
  checkedAt: string
  details?: BackendDetail[]
}

export type StoreId =
  | 'sessions'
  | 'rate-limits'
  | 'human-review'
  | 'user-settings'
  | 'audit'
  | 'governance-data'
  | 'change-freeze'
  | 'tenant-registry'
  | 'storage-history'
  | 'caches'

export type StoreBackend = 'redis' | 'cosmos' | 'file' | 'memory'

/**
 * What an operator can rely on for a store right now.
 * - durable: survives a portal restart (and is shared across instances).
 * - single-writer-file: survives a restart on the same persistent directory;
 *   unsafe with more than one instance.
 * - ephemeral-file: a file in a location the host may clear.
 * - memory-only: lost on every restart, not shared across instances.
 * - unavailable: the data cannot be read or saved right now.
 */
export type Durability = 'durable' | 'single-writer-file' | 'ephemeral-file' | 'memory-only' | 'unavailable'

export interface StoreHealth {
  id: StoreId
  name: string
  backend: StoreBackend
  durability: Durability
  status: StorageStatus
  reason: StorageReason
  /** One plain sentence, for example "Redis, healthy". */
  headline: string
  /** What happens to the data on a restart or loss of the backend. */
  consequence: string
}

export type StorageComponent = 'sessions' | 'rate-limits' | 'response-cache' | 'audit'

export interface ObservedState {
  component: StorageComponent
  /** `fallback` means the shared backend was expected but this process is using a local fallback. */
  mode: 'primary' | 'fallback'
  since: string
  reason: StorageReason
  /** True while the most recent runtime write failed and has not succeeded since. */
  failing: boolean
  lastFailureAt: string | null
  lastFailureReason: StorageReason | null
}

export type OverallStatus = 'ok' | 'attention' | 'failing'

export interface StorageHealthReport {
  checkedAt: string
  /** True when this response reuses a recent probe instead of running a new one. */
  cached: boolean
  ageSeconds: number
  overall: { status: OverallStatus; summary: string }
  backends: BackendHealth[]
  stores: StoreHealth[]
  observed: ObservedState[]
  /** Fixed notes about what a probe cannot prove. */
  limits: string[]
}
