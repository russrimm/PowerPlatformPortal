import type { HitlDecision } from '@/lib/schemas/hitl'
import type { HitlReviewRecord } from '@/lib/hitl-store'

/** Lease a reviewer holds while the Power Platform callback is in flight. */
export const HITL_CLAIM_TTL_MS = 2 * 60 * 1000
export const HITL_MAX_RECORDS_PER_TENANT = 1000
/**
 * Retention is separate from the claim lease. A pending review is a business
 * decision that can wait days, so it is kept for the longest period a waiting
 * Power Automate flow can stay paused.
 */
export const HITL_PENDING_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
/** Completed and cancelled records stay readable for a short audit window. */
export const HITL_TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export class HitlStoreError extends Error {
  readonly statusCode: number
  /** Safe to return to the browser; never includes internal detail. */
  readonly clientMessage: string

  constructor(message: string, statusCode: number, clientMessage: string) {
    super(message)
    this.name = 'HitlStoreError'
    this.statusCode = statusCode
    this.clientMessage = clientMessage
  }
}

/** The durable store is required but cannot be used right now. Fail closed. */
export class HitlStoreUnavailableError extends HitlStoreError {
  constructor(reason: string) {
    super(
      `Human review store unavailable: ${reason}`,
      503,
      'Human review storage is temporarily unavailable. Try again shortly.',
    )
    this.name = 'HitlStoreUnavailableError'
  }
}

export class HitlStoreCapacityError extends HitlStoreError {
  constructor() {
    super(
      'Human review request capacity reached for this tenant',
      429,
      'Human review request capacity reached for this tenant',
    )
    this.name = 'HitlStoreCapacityError'
  }
}

export class HitlStoreScopeError extends HitlStoreError {
  constructor() {
    super('Invalid human review tenant scope', 403, 'Invalid tenant scope')
    this.name = 'HitlStoreScopeError'
  }
}

/**
 * Persistence contract. Every method is partitioned by an already normalized
 * tenant id, and every state transition is an atomic compare-and-set so two
 * instances sharing one store cannot both win a claim.
 */
export interface HitlStoreBackend {
  /** Throws HitlStoreCapacityError when the tenant has no room and nothing is removable. */
  create(record: HitlReviewRecord): Promise<void>
  list(tenantId: string): Promise<HitlReviewRecord[]>
  get(tenantId: string, id: string): Promise<HitlReviewRecord | null>
  /** Succeeds for pending records and for claims whose lease has expired. */
  claim(
    tenantId: string,
    id: string,
    respondedBy: string | null,
    now: number,
  ): Promise<HitlReviewRecord | null>
  release(tenantId: string, id: string, respondedBy: string | null): Promise<boolean>
  complete(input: {
    tenantId: string
    id: string
    decision: HitlDecision
    responseText: string
    response: Record<string, unknown>
    respondedBy: string | null
    respondedAt: string
  }): Promise<HitlReviewRecord | null>
  cancel(
    tenantId: string,
    id: string,
    respondedBy: string | null,
    respondedAt: string,
  ): Promise<HitlReviewRecord | null>
}
