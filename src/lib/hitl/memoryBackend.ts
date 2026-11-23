import type { HitlReviewRecord } from '@/lib/hitl-store'

import {
  HITL_CLAIM_TTL_MS,
  HITL_MAX_RECORDS_PER_TENANT,
  HitlStoreCapacityError,
  type HitlStoreBackend,
} from './backend'

type GlobalWithHitlStore = typeof globalThis & {
  __portal360HitlRequests?: Map<string, HitlReviewRecord>
}

/**
 * Process-local store for local development and tests only. Records are lost on
 * restart and invisible to other instances, so production never selects it.
 */
export function createMemoryHitlBackend(): HitlStoreBackend {
  const globalStore = globalThis as GlobalWithHitlStore
  const requests = globalStore.__portal360HitlRequests ?? new Map<string, HitlReviewRecord>()
  globalStore.__portal360HitlRequests = requests

  const keyOf = (tenantId: string, id: string) => `${tenantId}:${id}`
  const tenantEntries = (tenantId: string) =>
    [...requests.entries()].filter(([key]) => key.startsWith(`${tenantId}:`))

  return {
    async create(record) {
      const tenantId = record.tenantId.toLowerCase()
      const tenantRecords = tenantEntries(tenantId).sort(
        ([, a], [, b]) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
      )
      if (tenantRecords.length >= HITL_MAX_RECORDS_PER_TENANT) {
        const removable = tenantRecords.find(
          ([, r]) => r.status !== 'pending' && r.status !== 'responding',
        )
        if (!removable) throw new HitlStoreCapacityError()
        requests.delete(removable[0])
      }
      requests.set(keyOf(tenantId, record.id), { ...record })
    },

    async list(tenantId) {
      return tenantEntries(tenantId).map(([, record]) => ({ ...record }))
    },

    async get(tenantId, id) {
      const record = requests.get(keyOf(tenantId, id))
      return record ? { ...record } : null
    },

    async claim(tenantId, id, respondedBy, now) {
      const key = keyOf(tenantId, id)
      const record = requests.get(key)
      const claimExpired =
        record?.status === 'responding' &&
        record.claimExpiresAt !== null &&
        Date.parse(record.claimExpiresAt) <= now
      if (!record || (record.status !== 'pending' && !claimExpired)) return null

      const claimed: HitlReviewRecord = {
        ...record,
        status: 'responding',
        respondedBy,
        claimExpiresAt: new Date(now + HITL_CLAIM_TTL_MS).toISOString(),
      }
      requests.set(key, claimed)
      return { ...claimed }
    },

    async release(tenantId, id, respondedBy) {
      const key = keyOf(tenantId, id)
      const record = requests.get(key)
      if (!record || record.status !== 'responding' || record.respondedBy !== respondedBy) {
        return false
      }
      requests.set(key, { ...record, status: 'pending', respondedBy: null, claimExpiresAt: null })
      return true
    },

    async complete(input) {
      const key = keyOf(input.tenantId, input.id)
      const record = requests.get(key)
      if (!record || record.status !== 'responding' || record.respondedBy !== input.respondedBy) {
        return null
      }
      const updated: HitlReviewRecord = {
        ...record,
        status: input.decision,
        respondedAt: input.respondedAt,
        respondedBy: input.respondedBy,
        responseText: input.responseText,
        response: input.response,
        claimExpiresAt: null,
      }
      requests.set(key, updated)
      return { ...updated }
    },

    async cancel(tenantId, id, respondedBy, respondedAt) {
      const key = keyOf(tenantId, id)
      const record = requests.get(key)
      if (!record || record.status !== 'pending') return null
      const updated: HitlReviewRecord = {
        ...record,
        status: 'cancelled',
        respondedAt,
        respondedBy,
        claimExpiresAt: null,
      }
      requests.set(key, updated)
      return { ...updated }
    },
  }
}
