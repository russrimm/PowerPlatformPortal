import { FileStoreError } from '@/lib/fileStore'

import { classifyBackendError, type ClassifyOptions } from './classify'
import type { StorageReason, StoreId } from './types'

/**
 * A portal-owned store could not be read, so what it holds is unknown.
 *
 * Pages need this to say "unavailable" instead of showing an empty list, a zero
 * count or "no baseline". It carries only a store name and a reason from the
 * closed storage-health vocabulary, never the upstream error text, which can
 * hold connection strings, host names, tenant IDs or file paths.
 */
export class StoreUnavailableError extends Error {
  readonly code = 'storage_unavailable'

  constructor(readonly store: StoreId, readonly reason: StorageReason) {
    super(`Portal storage is unavailable (${store}: ${reason}).`)
    this.name = 'StoreUnavailableError'
  }
}

export function isStoreUnavailableError(error: unknown): error is StoreUnavailableError {
  return error instanceof StoreUnavailableError
}

/** Reduces any thrown value to a `StoreUnavailableError` using the storage-health classifier. */
export function toStoreUnavailable(store: StoreId, error: unknown, options?: ClassifyOptions): StoreUnavailableError {
  if (error instanceof StoreUnavailableError) return error
  if (error instanceof FileStoreError) return new StoreUnavailableError(store, error.reason)
  return new StoreUnavailableError(store, classifyBackendError(error, options).reason)
}

/**
 * Response body for an unavailable store. The reason code is included only when
 * the caller may see storage health (portal administrators); everyone else gets
 * the fact that storage is unavailable and nothing about why.
 */
export function storeUnavailableBody(error: StoreUnavailableError, includeReason: boolean): Record<string, unknown> {
  return {
    error: 'Portal storage is unavailable.',
    code: error.code,
    ...(includeReason ? { storageReason: error.reason } : {}),
  }
}
