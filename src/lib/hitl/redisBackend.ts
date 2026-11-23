import { logger } from '@/lib/logger'
import type { HitlReviewRecord, HitlStatus } from '@/lib/hitl-store'

import {
  HITL_CLAIM_TTL_MS,
  HITL_MAX_RECORDS_PER_TENANT,
  HITL_PENDING_RETENTION_MS,
  HITL_TERMINAL_RETENTION_MS,
  HitlStoreCapacityError,
  HitlStoreError,
  HitlStoreUnavailableError,
  type HitlStoreBackend,
} from './backend'

/** The subset of the node-redis client this store uses. */
export interface HitlRedisClient {
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>
  hGetAll(key: string): Promise<Record<string, string>>
  zRange(key: string, min: number, max: number, options?: { REV?: boolean }): Promise<string[]>
  zRem(key: string, members: string[]): Promise<number>
}

/*
 * Layout, per tenant. The tenant id is a hash tag so every key of one tenant
 * lands in one cluster slot and one script can touch them together:
 *   hitl:{<tenant>}:r:<id>  hash  one review request
 *   hitl:{<tenant>}:idx     zset  request ids scored by creation time (ms)
 *
 * The hash keeps the immutable request in `data` and the mutable workflow state
 * in plain fields so scripts can compare and set them without decoding JSON.
 * Nullable values are JSON encoded so null stays distinct from an empty string.
 */
const recordKey = (tenantId: string, id: string) => `hitl:{${tenantId}}:r:${id}`
const recordPrefix = (tenantId: string) => `hitl:{${tenantId}}:r:`
const indexKey = (tenantId: string) => `hitl:{${tenantId}}:idx`

// KEYS[1]=record KEYS[2]=index
// ARGV: 1 id, 2 createdMs, 3 max, 4 retentionMs, 5 record key prefix, 6.. field/value pairs
const CREATE_SCRIPT = `
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[3]) then
  local ids = redis.call('ZRANGE', KEYS[2], 0, -1)
  for _, oid in ipairs(ids) do
    local st = redis.call('HGET', ARGV[5] .. oid, 'status')
    if not st then
      redis.call('ZREM', KEYS[2], oid)
      if redis.call('ZCARD', KEYS[2]) < tonumber(ARGV[3]) then break end
    elseif st ~= 'pending' and st ~= 'responding' then
      redis.call('DEL', ARGV[5] .. oid)
      redis.call('ZREM', KEYS[2], oid)
      break
    end
  end
  if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[3]) then
    return 0
  end
end
local fields = {}
for i = 6, #ARGV do fields[#fields + 1] = ARGV[i] end
redis.call('HSET', KEYS[1], unpack(fields))
redis.call('PEXPIRE', KEYS[1], ARGV[4])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[4]) + ${HITL_TERMINAL_RETENTION_MS})
return 1
`

// KEYS[1]=record; ARGV: 1 nowMs, 2 leaseExpiresMs, 3 respondedBy (JSON)
const CLAIM_SCRIPT = `
local st = redis.call('HGET', KEYS[1], 'status')
if not st then return 0 end
local claimMs = tonumber(redis.call('HGET', KEYS[1], 'claimExpiresAtMs') or '0') or 0
local expired = st == 'responding' and claimMs > 0 and claimMs <= tonumber(ARGV[1])
if st ~= 'pending' and not expired then return 0 end
redis.call('HSET', KEYS[1], 'status', 'responding', 'respondedBy', ARGV[3], 'claimExpiresAtMs', ARGV[2])
return redis.call('HGETALL', KEYS[1])
`

// KEYS[1]=record; ARGV: 1 respondedBy (JSON)
const RELEASE_SCRIPT = `
if redis.call('HGET', KEYS[1], 'status') ~= 'responding' then return 0 end
if redis.call('HGET', KEYS[1], 'respondedBy') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'status', 'pending', 'respondedBy', 'null', 'claimExpiresAtMs', '0')
return 1
`

// KEYS[1]=record; ARGV: 1 respondedBy (JSON), 2 decision, 3 respondedAt (JSON),
// 4 responseText (JSON), 5 response (JSON), 6 terminal retention ms
const COMPLETE_SCRIPT = `
if redis.call('HGET', KEYS[1], 'status') ~= 'responding' then return 0 end
if redis.call('HGET', KEYS[1], 'respondedBy') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'status', ARGV[2], 'respondedAt', ARGV[3], 'responseText', ARGV[4], 'response', ARGV[5], 'claimExpiresAtMs', '0')
redis.call('PEXPIRE', KEYS[1], ARGV[6])
return redis.call('HGETALL', KEYS[1])
`

// KEYS[1]=record; ARGV: 1 respondedBy (JSON), 2 respondedAt (JSON), 3 terminal retention ms
const CANCEL_SCRIPT = `
if redis.call('HGET', KEYS[1], 'status') ~= 'pending' then return 0 end
redis.call('HSET', KEYS[1], 'status', 'cancelled', 'respondedBy', ARGV[1], 'respondedAt', ARGV[2], 'claimExpiresAtMs', '0')
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return redis.call('HGETALL', KEYS[1])
`

export const HITL_REDIS_SCRIPTS = {
  create: CREATE_SCRIPT,
  claim: CLAIM_SCRIPT,
  release: RELEASE_SCRIPT,
  complete: COMPLETE_SCRIPT,
  cancel: CANCEL_SCRIPT,
} as const

type ImmutableFields = Pick<
  HitlReviewRecord,
  | 'id'
  | 'tenantId'
  | 'title'
  | 'message'
  | 'assignedTo'
  | 'inputs'
  | 'metadata'
  | 'notificationUrl'
  | 'createdAt'
>

export function serializeRecord(record: HitlReviewRecord): string[] {
  const data: ImmutableFields = {
    id: record.id,
    tenantId: record.tenantId,
    title: record.title,
    message: record.message,
    assignedTo: record.assignedTo,
    inputs: record.inputs,
    metadata: record.metadata,
    notificationUrl: record.notificationUrl,
    createdAt: record.createdAt,
  }
  return [
    'data', JSON.stringify(data),
    'status', record.status,
    'respondedBy', JSON.stringify(record.respondedBy),
    'respondedAt', JSON.stringify(record.respondedAt),
    'responseText', JSON.stringify(record.responseText),
    'response', JSON.stringify(record.response),
    'claimExpiresAtMs', String(record.claimExpiresAt ? Date.parse(record.claimExpiresAt) : 0),
  ]
}

export function deserializeRecord(hash: Record<string, string>): HitlReviewRecord | null {
  if (!hash.data || !hash.status) return null
  try {
    const data = JSON.parse(hash.data) as ImmutableFields
    const claimMs = Number(hash.claimExpiresAtMs ?? '0')
    return {
      ...data,
      status: hash.status as HitlStatus,
      respondedBy: JSON.parse(hash.respondedBy ?? 'null') as string | null,
      respondedAt: JSON.parse(hash.respondedAt ?? 'null') as string | null,
      responseText: JSON.parse(hash.responseText ?? 'null') as string | null,
      response: JSON.parse(hash.response ?? 'null') as Record<string, unknown> | null,
      claimExpiresAt: claimMs > 0 ? new Date(claimMs).toISOString() : null,
    }
  } catch {
    return null
  }
}

function flatToHash(flat: unknown): Record<string, string> | null {
  if (!Array.isArray(flat)) return null
  const hash: Record<string, string> = {}
  for (let i = 0; i + 1 < flat.length; i += 2) hash[String(flat[i])] = String(flat[i + 1])
  return hash
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

/** Any transport or server failure becomes an explicit 503; it never degrades to memory. */
async function guard<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof HitlStoreError) throw error
    const code = errorCode(error)
    logger.warn(`[HITL] Durable store ${operation} failed${code ? ` (${code})` : ''}`)
    throw new HitlStoreUnavailableError(`${operation} failed`)
  }
}

export function createRedisHitlBackend(redis: HitlRedisClient): HitlStoreBackend {
  const runRecordScript = async (
    script: string,
    tenantId: string,
    id: string,
    args: string[],
  ): Promise<unknown> =>
    redis.eval(script, { keys: [recordKey(tenantId, id)], arguments: args })

  const recordFromScript = (reply: unknown): HitlReviewRecord | null => {
    const hash = flatToHash(reply)
    return hash ? deserializeRecord(hash) : null
  }

  return {
    create: (record) =>
      guard('create', async () => {
        const tenantId = record.tenantId.toLowerCase()
        const created = await redis.eval(CREATE_SCRIPT, {
          keys: [recordKey(tenantId, record.id), indexKey(tenantId)],
          arguments: [
            record.id,
            String(Date.parse(record.createdAt)),
            String(HITL_MAX_RECORDS_PER_TENANT),
            String(HITL_PENDING_RETENTION_MS),
            recordPrefix(tenantId),
            ...serializeRecord(record),
          ],
        })
        if (created !== 1) throw new HitlStoreCapacityError()
      }),

    list: (tenantId) =>
      guard('list', async () => {
        const ids = await redis.zRange(indexKey(tenantId), 0, -1, { REV: true })
        const hashes = await Promise.all(ids.map((id) => redis.hGetAll(recordKey(tenantId, id))))
        const records: HitlReviewRecord[] = []
        const stale: string[] = []
        hashes.forEach((hash, index) => {
          const record = deserializeRecord(hash)
          if (record) records.push(record)
          else if (Object.keys(hash).length === 0) stale.push(ids[index])
          else logger.warn('[HITL] Skipping an unreadable review record')
        })
        // Expired records leave their index entry behind; trim it lazily.
        if (stale.length > 0) await redis.zRem(indexKey(tenantId), stale).catch(() => 0)
        return records
      }),

    get: (tenantId, id) =>
      guard('get', async () => deserializeRecord(await redis.hGetAll(recordKey(tenantId, id)))),

    claim: (tenantId, id, respondedBy, now) =>
      guard('claim', async () =>
        recordFromScript(
          await runRecordScript(CLAIM_SCRIPT, tenantId, id, [
            String(now),
            String(now + HITL_CLAIM_TTL_MS),
            JSON.stringify(respondedBy),
          ]),
        ),
      ),

    release: (tenantId, id, respondedBy) =>
      guard('release', async () =>
        (await runRecordScript(RELEASE_SCRIPT, tenantId, id, [JSON.stringify(respondedBy)])) === 1,
      ),

    complete: (input) =>
      guard('complete', async () =>
        recordFromScript(
          await runRecordScript(COMPLETE_SCRIPT, input.tenantId, input.id, [
            JSON.stringify(input.respondedBy),
            input.decision,
            JSON.stringify(input.respondedAt),
            JSON.stringify(input.responseText),
            JSON.stringify(input.response),
            String(HITL_TERMINAL_RETENTION_MS),
          ]),
        ),
      ),

    cancel: (tenantId, id, respondedBy, respondedAt) =>
      guard('cancel', async () =>
        recordFromScript(
          await runRecordScript(CANCEL_SCRIPT, tenantId, id, [
            JSON.stringify(respondedBy),
            JSON.stringify(respondedAt),
            String(HITL_TERMINAL_RETENTION_MS),
          ]),
        ),
      ),
  }
}
