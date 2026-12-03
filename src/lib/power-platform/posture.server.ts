import 'server-only'

import type { Session } from 'next-auth'

import { causeFromDelegatedAuth } from '@/lib/accessCause'
import { ADMIN_ACTIVITY_CATEGORY, toAdminActivityEntries } from '@/lib/adminActivity'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { listChangeFreezeWindows } from '@/lib/changeFreeze'
import type { ChangeFreezeWindow } from '@/lib/changeTimeline'
import { isCosmosConfigured } from '@/lib/cosmos/cosmosClient'
import { queryAuditLogs } from '@/lib/dal/auditLogs'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import type { StoredAuditLogRecord } from '@/lib/dto/audit-log'
import { listHitlReviewRequests } from '@/lib/hitl-store'
import { collectDataverseCapacity } from '@/lib/power-platform/drift/collectors/dataverseCapacity'
import { collectEnvironments } from '@/lib/power-platform/drift/collectors/environments'
import { buildDriftReport } from '@/lib/power-platform/drift/engine'
import { getDriftBaselineOrThrow, listDriftSnapshotsOrThrow } from '@/lib/power-platform/drift/store'
import {
  summarizeCapacity,
  summarizeDrift,
  summarizeEnvironments,
  unavailableTile,
  type ActivityPosture,
  type CapacityPosture,
  type DriftPosture,
  type EnvironmentsPosture,
  type PostureReport,
  type PostureSignal,
  type PostureSignalMap,
  type PostureTileBase,
  type ReviewPosture,
} from '@/lib/power-platform/posture'
import { isStoreUnavailableError } from '@/lib/storageHealth/unavailable'

const TILE_TIMEOUT_MS = 12_000
const ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000
const ACTIVITY_PAGE_SIZE = 50

/** Thrown inside a cached loader so a failed tile is reported but never cached. */
class PostureTileError extends Error {
  constructor(readonly tile: PostureTileBase) {
    super(tile.note ?? 'Posture tile unavailable')
  }
}

function withTimeout<T>(operation: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${TILE_TIMEOUT_MS}ms`)), TILE_TIMEOUT_MS)
    timer.unref?.()
  })
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer))
}

/** Runs one tile loader and converts every failure into that tile's own status and cause. */
async function settleTile<T extends PostureTileBase>(
  label: string,
  empty: Omit<T, keyof PostureTileBase>,
  load: () => Promise<T>,
  /** What an unclassified failure most likely means: Microsoft's service, or the portal's own storage. */
  source: 'service' | 'storage' = 'service',
): Promise<T> {
  try {
    return await withTimeout(load(), label)
  } catch (error) {
    if (error instanceof PostureTileError) return { ...empty, ...error.tile } as T
    if (isDelegatedAuthRequiredError(error)) {
      const why = causeFromDelegatedAuth(error)
      const note = why.cause === 'consent_required'
        ? 'An administrator must grant consent before this can be shown.'
        : why.cause === 'interaction_required'
          ? 'An extra sign-in step is required before this can be shown.'
          : 'Your sign-in expired.'
      return unavailableTile<T>(empty, 'unauthorized', note, why)
    }
    if (error instanceof TenantAccessError && error.status === 403) {
      return unavailableTile<T>(empty, 'unauthorized', 'Your portal role does not include this signal.', {
        cause: 'portal_permission',
        ...(error.requiredPermission ? { requiredPermission: error.requiredPermission } : {}),
      })
    }
    if (isStoreUnavailableError(error)) {
      return unavailableTile<T>(empty, 'unavailable', 'Portal storage is unavailable.', { cause: 'storage_unavailable' })
    }
    console.error(`[pp-posture:${label}] failed:`, error)
    return unavailableTile<T>(empty, 'unavailable', 'This signal could not be loaded.', {
      cause: source === 'storage' ? 'storage_unavailable' : 'service_unavailable',
    })
  }
}

const EMPTY_ENVIRONMENTS = { total: 0, managed: 0, unknownManaged: 0, bySku: {}, unmanagedCritical: 0 }
const EMPTY_CAPACITY = { buckets: [], highestPercent: null, highestLabel: null }
const EMPTY_DRIFT = { hasBaseline: false, capturedAt: null, findings: 0, high: 0, medium: 0 }
const EMPTY_REVIEW = { pending: 0 }
const EMPTY_ACTIVITY = { actions: 0, capped: false, failures: 0, freezeOverrides: 0, activeFreezes: [] }

export interface PostureContext {
  tenantId: string
  session: Session
  canViewAudit: boolean
}

interface RecentActivity {
  ok: boolean
  items: StoredAuditLogRecord[]
  continuationToken?: string
}

/** Reads audit records for a window. The caller decides how access was authorized. */
export type RecentActivityReader = (start: string, end: string) => Promise<RecentActivity>

function loadEnvironments({ session }: PostureContext): Promise<EnvironmentsPosture> {
  const key = scopeCacheKey('power-platform:posture:environments', session)
  return settleTile('environments', EMPTY_ENVIRONMENTS, () =>
    cache5min(key, async () => {
      const { result, environments } = await collectEnvironments()
      if (result.status !== 'ok') {
        throw new PostureTileError({
          status: result.status, note: result.note, cause: result.cause, requiredScopes: result.requiredScopes,
        })
      }
      return summarizeEnvironments(environments)
    }),
  )
}

function loadCapacity({ session }: PostureContext): Promise<CapacityPosture> {
  const key = scopeCacheKey('power-platform:posture:capacity', session)
  return settleTile('capacity', EMPTY_CAPACITY, () =>
    cache5min(key, async () => {
      const result = await collectDataverseCapacity()
      if (result.status !== 'ok') {
        throw new PostureTileError({
          status: result.status, note: result.note, cause: result.cause, requiredScopes: result.requiredScopes,
        })
      }
      return summarizeCapacity(result.facts)
    }),
  )
}

/** Reads the most recent stored snapshot. It never triggers a live collection. */
export function loadDriftPosture(tenantId: string): Promise<DriftPosture> {
  return settleTile('drift', EMPTY_DRIFT, async () => {
    // Strict reads: an unreadable store must not look like "no snapshot yet".
    const [baseline, history] = await Promise.all([
      getDriftBaselineOrThrow(tenantId),
      listDriftSnapshotsOrThrow(tenantId, 50),
    ])
    const [latest, ...earlier] = history
    if (!latest) {
      throw new PostureTileError({
        status: 'unavailable',
        note: 'No drift snapshot has been captured yet.',
        cause: 'no_data',
      })
    }
    return summarizeDrift(buildDriftReport(latest, baseline, earlier))
  }, 'storage')
}

export function loadReviewPosture(tenantId: string): Promise<ReviewPosture> {
  return settleTile('review', EMPTY_REVIEW, async () => {
    const pending = await listHitlReviewRequests(tenantId, { status: 'pending' })
    return { status: 'ok', pending: pending.length }
  }, 'storage')
}

export function loadActivityPosture(
  readRecent: RecentActivityReader,
  listFreezeWindows?: () => Promise<ChangeFreezeWindow[]>,
): Promise<ActivityPosture> {
  return settleTile('activity', EMPTY_ACTIVITY, async () => {
    if (!isCosmosConfigured()) {
      throw new PostureTileError({ status: 'unavailable', note: 'Audit storage is not configured.', cause: 'not_configured' })
    }

    const now = new Date()
    const [result, windows] = await Promise.all([
      readRecent(new Date(now.getTime() - ACTIVITY_WINDOW_MS).toISOString(), now.toISOString()),
      listFreezeWindows ? listFreezeWindows() : Promise.resolve([]),
    ])
    if (!result.ok) {
      throw new PostureTileError({ status: 'unavailable', note: 'This signal could not be loaded.' })
    }

    const entries = toAdminActivityEntries(result.items)
    const time = now.getTime()
    return {
      status: 'ok',
      actions: entries.length,
      capped: Boolean(result.continuationToken),
      failures: entries.filter(entry => entry.result === 'failure').length,
      freezeOverrides: entries.filter(entry => entry.freezeOverride).length,
      activeFreezes: windows
        .filter(window => Date.parse(window.start) <= time && time <= Date.parse(window.end))
        .map(window => ({ id: window.id, name: window.name, end: window.end })),
    }
  }, 'storage')
}

function loadInteractiveActivity({ canViewAudit }: PostureContext): Promise<ActivityPosture> {
  if (!canViewAudit) {
    return Promise.resolve(unavailableTile<ActivityPosture>(
      EMPTY_ACTIVITY, 'unauthorized', 'Your portal role does not include audit access.',
      { cause: 'portal_permission', requiredPermission: 'audit.view' },
    ))
  }
  return loadActivityPosture(
    (start, end) => queryAuditLogs({
      start, end, category: ADMIN_ACTIVITY_CATEGORY, limit: ACTIVITY_PAGE_SIZE,
    }),
    listChangeFreezeWindows,
  )
}

export async function buildPostureReport(context: PostureContext): Promise<PostureReport> {
  const [environments, capacity, drift, review, activity] = await Promise.all([
    loadPostureSignal('environments', context),
    loadPostureSignal('capacity', context),
    loadPostureSignal('drift', context),
    loadPostureSignal('review', context),
    loadPostureSignal('activity', context),
  ])
  return { generatedAt: new Date().toISOString(), environments, capacity, drift, review, activity }
}

const LOADERS: { [K in PostureSignal]: (context: PostureContext) => Promise<PostureSignalMap[K]> } = {
  environments: loadEnvironments,
  capacity: loadCapacity,
  drift: ({ tenantId }) => loadDriftPosture(tenantId),
  review: ({ tenantId }) => loadReviewPosture(tenantId),
  activity: loadInteractiveActivity,
}

/**
 * Loads one check. Every failure becomes that tile's own status and cause, so this
 * resolves with a tile rather than rejecting. Environments and capacity keep their
 * five-minute server caches, so the home page can ask for each check on its own.
 */
export function loadPostureSignal<K extends PostureSignal>(signal: K, context: PostureContext): Promise<PostureSignalMap[K]> {
  return LOADERS[signal](context)
}
