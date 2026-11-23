import 'server-only'

import crypto from 'crypto'

import { NextResponse } from 'next/server'

import { toClientError } from '@/lib/api-errors'
import {
  HitlStoreError,
  HitlStoreScopeError,
  HitlStoreUnavailableError,
  type HitlStoreBackend,
} from '@/lib/hitl/backend'
import { createMemoryHitlBackend } from '@/lib/hitl/memoryBackend'
import { createRedisHitlBackend, type HitlRedisClient } from '@/lib/hitl/redisBackend'
import { logger } from '@/lib/logger'
import { getRedisClient, isRedisEnabledForRuntime } from '@/lib/redis/client'
import type { HitlDecision, HitlInputField } from '@/lib/schemas/hitl'
import { GUID_RE } from '@/lib/validators'

export type HitlStatus = 'pending' | 'responding' | HitlDecision | 'cancelled'

export interface HitlReviewRecord {
  id: string
  tenantId: string
  title: string
  message: string
  assignedTo: string | null
  inputs: HitlInputField[]
  metadata: Record<string, unknown>
  notificationUrl: string
  status: HitlStatus
  createdAt: string
  respondedAt: string | null
  respondedBy: string | null
  responseText: string | null
  response: Record<string, unknown> | null
  claimExpiresAt: string | null
}

export type HitlReviewDto = Omit<HitlReviewRecord, 'notificationUrl'>

export {
  HitlStoreCapacityError,
  HitlStoreError,
  HitlStoreScopeError,
  HitlStoreUnavailableError,
} from '@/lib/hitl/backend'

declare global {
  var __portal360HitlMemoryWarnedAt: number | undefined
}

const MEMORY_WARN_INTERVAL_MS = 5 * 60 * 1000

/**
 * Picks the store for this call. Redis is the only durable backend, so when it
 * is required (anything but local development and tests) an unconfigured or
 * unreachable Redis is an explicit error, never a silent per-process fallback.
 * Nothing is cached here: the shared client recovers on its own, so a failed
 * connection cannot become the permanent state of this store.
 */
async function resolveBackend(): Promise<HitlStoreBackend> {
  if (isRedisEnabledForRuntime()) {
    const redis = await getRedisClient()
    if (!redis) throw new HitlStoreUnavailableError('Redis is configured but unreachable')
    return createRedisHitlBackend(redis as unknown as HitlRedisClient)
  }

  if (process.env.NODE_ENV === 'production') {
    throw new HitlStoreUnavailableError('Redis is not configured')
  }

  const now = Date.now()
  if (now - (globalThis.__portal360HitlMemoryWarnedAt ?? 0) >= MEMORY_WARN_INTERVAL_MS) {
    globalThis.__portal360HitlMemoryWarnedAt = now
    logger.warn(
      '[HITL] Redis is not available; human review requests are kept in process memory and will be lost on restart. Development and test only.',
    )
  }
  return createMemoryHitlBackend()
}

/** Canonical partition key. Rejects anything that is not a tenant GUID. */
function normalizeTenantId(tenantId: string): string {
  if (typeof tenantId !== 'string' || !GUID_RE.test(tenantId)) throw new HitlStoreScopeError()
  return tenantId.toLowerCase()
}

/** A browser-safe error response for store failures, or null for other errors. */
export function hitlStoreErrorResponse(error: unknown): NextResponse | null {
  if (!(error instanceof HitlStoreError)) return null
  return toClientError(error, { fallback: error.clientMessage, logPrefix: 'HITL' })
}

function toDto(record: HitlReviewRecord): HitlReviewDto {
  const { notificationUrl: _notificationUrl, ...dto } = record
  return dto
}

export async function createHitlReviewRequest(input: {
  tenantId: string
  title: string
  message?: string
  assignedTo?: string
  inputs?: HitlInputField[]
  metadata?: Record<string, unknown>
  notificationUrl: string
}): Promise<HitlReviewDto> {
  normalizeTenantId(input.tenantId)
  const store = await resolveBackend()
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const record: HitlReviewRecord = {
    id,
    tenantId: input.tenantId,
    title: input.title,
    message: input.message ?? '',
    assignedTo: input.assignedTo?.trim() || null,
    inputs: input.inputs ?? [],
    metadata: {
      scenario: 'copilot-connector-risk-review',
      source: 'copilot-studio-workflow',
      ...(input.metadata ?? {}),
    },
    notificationUrl: input.notificationUrl,
    status: 'pending',
    createdAt: now,
    respondedAt: null,
    respondedBy: null,
    responseText: null,
    response: null,
    claimExpiresAt: null,
  }

  await store.create(record)
  return toDto(record)
}

export async function listHitlReviewRequests(
  tenantId: string,
  filters: { status?: HitlStatus; scenario?: string } = {},
): Promise<HitlReviewDto[]> {
  const tenant = normalizeTenantId(tenantId)
  const records = await (await resolveBackend()).list(tenant)
  return records
    .filter((record) => !filters.status || record.status === filters.status)
    .filter((record) => !filters.scenario || record.metadata.scenario === filters.scenario)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map(toDto)
}

export async function getHitlReviewRequest(
  tenantId: string,
  id: string,
): Promise<HitlReviewRecord | null> {
  const tenant = normalizeTenantId(tenantId)
  if (!GUID_RE.test(id)) return null
  return (await resolveBackend()).get(tenant, id)
}

export type HitlClaimState = 'pending' | 'active' | 'expired' | 'terminal'

// A responding record without a parseable expiry is treated as active so it is
// never re-claimed while a callback may still be in flight.
export function getHitlClaimState(record: HitlReviewRecord, now = Date.now()): HitlClaimState {
  if (record.status === 'pending') return 'pending'
  if (record.status !== 'responding') return 'terminal'
  const expiresAt = record.claimExpiresAt === null ? Number.NaN : Date.parse(record.claimExpiresAt)
  return Number.isFinite(expiresAt) && expiresAt <= now ? 'expired' : 'active'
}

export async function claimHitlReviewRequest(
  tenantId: string,
  id: string,
  respondedBy: string | null,
): Promise<HitlReviewRecord | null> {
  const tenant = normalizeTenantId(tenantId)
  if (!GUID_RE.test(id)) return null
  return (await resolveBackend()).claim(tenant, id, respondedBy, Date.now())
}

/**
 * Best effort. A failed release grants nothing: the claim lease expires on its
 * own, so an unavailable store reports `false` instead of masking the original
 * failure the caller is already handling.
 */
export async function releaseHitlReviewRequest(
  tenantId: string,
  id: string,
  respondedBy: string | null,
): Promise<boolean> {
  const tenant = normalizeTenantId(tenantId)
  if (!GUID_RE.test(id)) return false
  try {
    return await (await resolveBackend()).release(tenant, id, respondedBy)
  } catch (error) {
    if (!(error instanceof HitlStoreError)) throw error
    logger.warn('[HITL] Could not release a review claim; it will expire on its own')
    return false
  }
}

export async function completeHitlReviewRequest(input: {
  tenantId: string
  id: string
  decision: HitlDecision
  responseText: string
  response: Record<string, unknown>
  respondedBy: string | null
}): Promise<HitlReviewDto | null> {
  const tenantId = normalizeTenantId(input.tenantId)
  if (!GUID_RE.test(input.id)) return null
  const completed = await (await resolveBackend()).complete({
    ...input,
    tenantId,
    respondedAt: new Date().toISOString(),
  })
  return completed ? toDto(completed) : null
}

export async function cancelHitlReviewRequest(
  tenantId: string,
  id: string,
  respondedBy: string | null = null,
): Promise<HitlReviewDto | null> {
  const tenant = normalizeTenantId(tenantId)
  if (!GUID_RE.test(id)) return null
  const cancelled = await (await resolveBackend()).cancel(
    tenant,
    id,
    respondedBy,
    new Date().toISOString(),
  )
  return cancelled ? toDto(cancelled) : null
}

export function isHitlConnectorAuthorized(request: Request): boolean {
  const configuredSecret = process.env.PORTAL360_HITL_CONNECTOR_SECRET?.trim()
  if (!configuredSecret) return false

  const headerSecret = request.headers.get('x-portal360-hitl-secret')?.trim()
  const authHeader = request.headers.get('authorization')?.trim()
  const bearerSecret = authHeader?.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : null
  const providedSecret = headerSecret || bearerSecret
  if (!providedSecret) return false

  const expected = Buffer.from(configuredSecret)
  const actual = Buffer.from(providedSecret)
  if (expected.length !== actual.length) return false

  return crypto.timingSafeEqual(expected, actual)
}