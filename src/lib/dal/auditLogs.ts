import "server-only"

import { randomUUID } from "crypto"
import type { FeedResponse, JSONObject } from "@azure/cosmos"
import type { z } from "zod"

import { requireAuthorizedTenant, resolveRegisteredTenantId, type AuthorizedTenantContext } from "@/lib/dal/authorized-tenant"
import {
  getCosmosContainers,
  getCosmosContainersReadOnly,
} from "@/lib/cosmos/cosmosClient"
import type {
  AuditLogBatchInput,
  StoredAuditLogRecord,
} from "@/lib/dto/audit-log"
import { AuditLogBatchSchema, AuditLogQuerySchema } from "@/lib/schemas/audit-log"

export async function saveAuditLogBatch(input: AuditLogBatchInput, context?: AuthorizedTenantContext) {
  const authorized = await requireAuthorizedTenant('portal.write', context)
  return saveAuditLogBatchForActor(input, authorized)
}

/**
 * Internal audit sink only, not a user-facing ingestion API. Security events,
 * including denied attempts and authenticated connector events, must be recorded
 * even when their actor has no permission to read or ingest arbitrary audit data.
 * Only securityAudit.ts may supply an actor directly.
 */
export async function saveAuditLogBatchForActor(
  input: AuditLogBatchInput,
  actor: { tenantId: string; userId: string },
) {
  const tenantId = await resolveRegisteredTenantId(actor.tenantId)
  if (!actor.userId) throw new Error("Audit actor is required")
  const parsed = AuditLogBatchSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.flatten(),
      saved: 0,
      failed: parsed.error.issues.length,
    }
  }

  const allowlistRaw = process.env.AUDIT_LOG_COSMOS_SERVICE_ALLOWLIST || ""
  const allowlist = allowlistRaw
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)

  const filteredInputRecords = allowlist.length
    ? parsed.data.records.filter((record) =>
        record.service ? allowlist.includes(record.service.toLowerCase()) : false
      )
    : parsed.data.records

  if (filteredInputRecords.length === 0) {
    return {
      ok: true,
      saved: 0,
      failed: 0,
      filtered: parsed.data.records.length,
    }
  }

  const { auditContainer } = await getCosmosContainers()
  const userId = actor.userId
  const now = new Date().toISOString()

  const records: StoredAuditLogRecord[] = filteredInputRecords.map((record) => ({
    ...record,
    id: record.id || record.recordId || randomUUID(),
    type: "auditRecord",
    tenantId,
    userId,
    createdAt: now,
    activityDateTime: record.activityDateTime || now,
    queryId: parsed.data.queryId,
    raw: record.raw || record,
  }))

  const operations = records.map((record) => ({
    operationType: "Upsert" as const,
    resourceBody: toJsonObject(record),
  }))

  const { saved, failed } = await executeBulkWithRetry(auditContainer, operations)

  return {
    ok: true,
    saved,
    failed,
    filtered: parsed.data.records.length - filteredInputRecords.length,
  }
}

function toJsonObject(value: unknown): JSONObject {
  return JSON.parse(JSON.stringify(value)) as JSONObject
}

export async function queryAuditLogs(rawQuery: unknown, context?: AuthorizedTenantContext) {
  const authorized = await requireAuthorizedTenant('audit.view', context)

  const parsed = AuditLogQuerySchema.safeParse(rawQuery)
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.flatten(),
      items: [],
      continuationToken: undefined,
    }
  }

  return withAuditLogQueryTimeout(queryAuditLogsFromCosmos(parsed.data, authorized))
}

type AuditLogQuery = z.infer<typeof AuditLogQuerySchema>

/**
 * Internal read for scheduled jobs that run with no signed-in user. It is not a
 * user-facing query: the caller must already have authenticated itself (for
 * example with the cron secret) and may only read a tenant that is registered.
 */
export async function queryAuditLogsForScheduledJob(tenantId: string, rawQuery: unknown) {
  const registeredTenantId = await resolveRegisteredTenantId(tenantId)
  const parsed = AuditLogQuerySchema.safeParse(rawQuery)
  if (!parsed.success) {
    return { ok: false as const, items: [] as StoredAuditLogRecord[], continuationToken: undefined }
  }
  return withAuditLogQueryTimeout(queryAuditLogsFromCosmos(parsed.data, { tenantId: registeredTenantId }))
}

async function queryAuditLogsFromCosmos(parsedQuery: AuditLogQuery, context: Pick<AuthorizedTenantContext, "tenantId">) {
  const { tenantId } = context
  const { auditContainer } = getCosmosContainersReadOnly()
  const {
    start,
    end,
    service,
    services,
    operation,
    category,
    resultStatus,
    actor,
    targetId,
    targetType,
    limit = 100,
    continuationToken,
  } = parsedQuery
  const cappedLimit = Math.min(limit, AUDIT_LOG_MAX_LIMIT)

  const cacheKey = buildAuditLogCacheKey(tenantId, parsedQuery)
  if (!continuationToken) {
    const cached = getCachedAuditLogResponse(cacheKey)
    if (cached) return cached
  }

  const where: string[] = ["c.type = @type", "c.tenantId = @tenantId"]
  const parameters: Array<{ name: string; value: string | number }> = [
    { name: "@type", value: "auditRecord" },
    { name: "@tenantId", value: tenantId },
  ]

  if (start) {
    where.push("c.activityDateTime >= @start")
    parameters.push({ name: "@start", value: start })
  }

  if (end) {
    where.push("c.activityDateTime <= @end")
    parameters.push({ name: "@end", value: end })
  }

  if (service) {
    where.push("c.service = @service")
    parameters.push({ name: "@service", value: service })
  }

  if (services?.length) {
    const names = services.map((value, index) => {
      const name = `@service${index}`
      parameters.push({ name, value })
      return name
    })
    where.push(`c.service IN (${names.join(", ")})`)
  }

  if (operation) {
    where.push("c.operation = @operation")
    parameters.push({ name: "@operation", value: operation })
  }

  if (category) {
    where.push("c.category = @category")
    parameters.push({ name: "@category", value: category })
  }

  if (resultStatus) {
    where.push("c.resultStatus = @resultStatus")
    parameters.push({ name: "@resultStatus", value: resultStatus })
  }

  if (actor) {
    where.push("(LOWER(c.userId) = @actor OR LOWER(c.userPrincipalName) = @actor OR LOWER(c.raw.userPrincipalName) = @actor)")
    parameters.push({ name: "@actor", value: actor.toLowerCase() })
  }

  if (targetId) {
    where.push("(c.raw.targetId = @targetId OR c.raw.resourceId = @targetId)")
    parameters.push({ name: "@targetId", value: targetId })
  }

  if (targetType) {
    where.push("(c.raw.targetType = @targetType OR c.raw.resourceType = @targetType)")
    parameters.push({ name: "@targetType", value: targetType })
  }

  // No TOP: it would cap the whole query, so a continuation token could never
  // reach later pages. Paging is bounded by maxItemCount below.
  const query = `SELECT
    c.id,
    c.activityDateTime,
    c.operation,
    c.service,
    c.resultStatus,
    c.category,
    c.queryId,
    c.type,
    c.tenantId,
    c.userId,
    c.userPrincipalName,
    c.raw
    FROM c WHERE ${where.join(" AND ")}
    ORDER BY c.activityDateTime DESC`

  let response: FeedResponse<StoredAuditLogRecord>
  try {
    response = await fetchWithRetry(() =>
      auditContainer.items
        .query(
          {
            query,
            parameters,
          },
          {
            maxItemCount: cappedLimit,
            continuationToken,
            partitionKey: tenantId,
          }
        )
        .fetchNext()
    )
  } catch (error) {
    if (!continuationToken && isThrottleError(error)) {
      const cached = getCachedAuditLogResponse(cacheKey, true)
      if (cached) {
        return { ...cached, stale: true }
      }
    }
    throw error
  }

  const result = {
    ok: true as const,
    items: response.resources,
    continuationToken: response.continuationToken,
  }

  if (!continuationToken) {
    setCachedAuditLogResponse(cacheKey, result)
  }

  return result
}

interface AuditLogCacheEntry {
  expiresAt: number
  value: {
    ok: true
    items: StoredAuditLogRecord[]
    continuationToken?: string
  }
}

const AUDIT_LOG_CACHE_TTL_MS = 120000
const AUDIT_LOG_CACHE_MAX_ENTRIES = 200
const AUDIT_LOG_MAX_LIMIT = 50
const AUDIT_LOG_QUERY_TIMEOUT_MS = 12000
const auditLogCache = new Map<string, AuditLogCacheEntry>()

function withAuditLogQueryTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer!: NodeJS.Timeout
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Audit log query timed out after ${AUDIT_LOG_QUERY_TIMEOUT_MS}ms`)),
      AUDIT_LOG_QUERY_TIMEOUT_MS
    )
    timer.unref?.()
  })

  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer))
}

function buildAuditLogCacheKey(
  tenantId: string,
  query: {
    start?: string
    end?: string
    service?: string
    services?: string[]
    operation?: string
    category?: string
    resultStatus?: string
    actor?: string
    targetId?: string
    targetType?: string
    limit?: number
    continuationToken?: string
  }
): string {
  return JSON.stringify({ tenantId, ...query })
}

function getCachedAuditLogResponse(
  key: string,
  allowStale = false
): AuditLogCacheEntry["value"] | null {
  const entry = auditLogCache.get(key)
  if (!entry) return null
  // An expired entry is kept (not deleted) so a throttled refresh can still fall
  // back to it as labeled-stale data; the size cap below bounds retention.
  if (Date.now() > entry.expiresAt && !allowStale) return null
  return entry.value
}

function setCachedAuditLogResponse(
  key: string,
  value: AuditLogCacheEntry["value"]
): void {
  // Delete first so a refreshed key moves to the newest position for eviction.
  auditLogCache.delete(key)
  auditLogCache.set(key, {
    expiresAt: Date.now() + AUDIT_LOG_CACHE_TTL_MS,
    value,
  })
  while (auditLogCache.size > AUDIT_LOG_CACHE_MAX_ENTRIES) {
    const oldest = auditLogCache.keys().next().value
    if (oldest === undefined) break
    auditLogCache.delete(oldest)
  }
}

interface CosmosThrottleError {
  code?: number | string
  retryAfterInMs?: number
  retryAfterInMilliseconds?: number
  headers?: Record<string, string>
}

const AUDIT_LOG_RETRY_MAX_ATTEMPTS = 3
const AUDIT_LOG_RETRY_BASE_DELAY_MS = 1000
const AUDIT_LOG_BULK_CHUNK_SIZE = 50
const AUDIT_LOG_BULK_MAX_ATTEMPTS = 4
const AUDIT_LOG_BULK_BASE_DELAY_MS = 750

function isThrottleError(error: unknown): error is CosmosThrottleError {
  const code = (error as CosmosThrottleError)?.code
  return code === 429 || code === "429"
}

async function fetchWithRetry<T>(action: () => Promise<T>): Promise<T> {
  let attempt = 0
  let lastError: unknown

  while (attempt < AUDIT_LOG_RETRY_MAX_ATTEMPTS) {
    try {
      return await action()
    } catch (error) {
      lastError = error
      const throttle = error as CosmosThrottleError
      if (!isThrottleError(throttle)) {
        throw error
      }

      attempt += 1
      if (attempt >= AUDIT_LOG_RETRY_MAX_ATTEMPTS) {
        break
      }

      const retryAfterMs =
        throttle.retryAfterInMs ??
        throttle.retryAfterInMilliseconds ??
        (throttle.headers?.["x-ms-retry-after-ms"]
          ? Number(throttle.headers["x-ms-retry-after-ms"])
          : undefined)

      const delayMs = retryAfterMs && Number.isFinite(retryAfterMs)
        ? retryAfterMs
        : AUDIT_LOG_RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1)

      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }

  throw lastError
}

async function executeBulkWithRetry(
  container: import("@azure/cosmos").Container,
  operations: Array<{ operationType: "Upsert"; resourceBody: JSONObject }>
): Promise<{ saved: number; failed: number }> {
  let saved = 0
  let failed = 0

  for (let i = 0; i < operations.length; i += AUDIT_LOG_BULK_CHUNK_SIZE) {
    let pending = operations.slice(i, i + AUDIT_LOG_BULK_CHUNK_SIZE)

    for (let attempt = 0; attempt < AUDIT_LOG_BULK_MAX_ATTEMPTS && pending.length; attempt += 1) {
      const result = await container.items.bulk(pending)
      const retryOps: typeof pending = []

      result.forEach((opResult, index) => {
        const status = opResult.statusCode ?? 0
        if (status === 429) {
          retryOps.push(pending[index])
        } else if (status >= 200 && status < 300) {
          saved += 1
        } else {
          failed += 1
        }
      })

      pending = retryOps
      if (!pending.length) break

      if (attempt < AUDIT_LOG_BULK_MAX_ATTEMPTS - 1) {
        const jitter = Math.floor(Math.random() * 250)
        const delayMs = AUDIT_LOG_BULK_BASE_DELAY_MS * Math.pow(2, attempt) + jitter
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }

    if (pending.length) {
      failed += pending.length
    }
  }

  return { saved, failed }
}
