import 'server-only'

import { randomUUID } from 'crypto'

import type { ChangeFreezeWindow } from '@/lib/changeTimeline'
import {
  getCosmosContainers,
  getCosmosContainersReadOnly,
  isCosmosConfigured,
} from '@/lib/cosmos/cosmosClient'
import { requireAuthorizedTenant, type AuthorizedTenantContext } from '@/lib/dal/authorized-tenant'
import { ChangeFreezeWindowInputSchema } from '@/lib/schemas/change-timeline'

const declaredWindowsByTenant = new Map<string, Map<string, ChangeFreezeWindow>>()
const windowCache = new Map<string, { expiresAt: number; value: ChangeFreezeWindow[] }>()
const CHANGE_FREEZE_DOCUMENT_TYPE = 'changeFreezeWindow'
const CHANGE_FREEZE_CACHE_TTL_MS = 5000

/**
 * Memory bounds for the process-local state used when Cosmos DB is not configured.
 *
 * Overflow policy (this is a safety control, so the two stores differ on purpose):
 * - `windowCache` only holds values derived from the stores above, so evicting an
 *   entry (expired first, then oldest-first) merely forces a recompute. It can
 *   never lose a declared freeze window.
 * - `declaredWindowsByTenant` is the only copy of a declared window in fallback
 *   mode. Evicting from it would silently let changes proceed during a freeze, so
 *   a declaration that would exceed a bound is rejected with a
 *   `ChangeFreezeCapacityError` and existing windows are never dropped.
 */
export const CHANGE_FREEZE_LIMITS = {
  maxFallbackTenants: 100,
  maxFallbackWindowsPerTenant: 500,
  maxCacheEntries: 256,
} as const

/** Raised when the fallback store cannot accept another declaration without dropping a window. */
export class ChangeFreezeCapacityError extends Error {
  readonly status = 503
  readonly code = 'change_freeze_capacity'

  constructor(scope: 'tenants' | 'windows') {
    super(
      scope === 'tenants'
        ? 'Change freeze fallback store is at its tenant limit; configure persistent storage.'
        : 'Change freeze fallback store is at its per-tenant window limit; configure persistent storage.',
    )
    this.name = 'ChangeFreezeCapacityError'
  }
}

/** Entry count of the derived window cache; exposed for bound tests only. */
export function getChangeFreezeCacheSizeForTests(): number {
  return windowCache.size
}

function setWindowCache(tenantId: string, value: ChangeFreezeWindow[]): void {
  const now = Date.now()
  // Re-insert so Map order reflects write order for oldest-first eviction.
  windowCache.delete(tenantId)
  if (windowCache.size >= CHANGE_FREEZE_LIMITS.maxCacheEntries) {
    for (const [key, entry] of windowCache) {
      if (entry.expiresAt <= now) windowCache.delete(key)
    }
  }
  while (windowCache.size >= CHANGE_FREEZE_LIMITS.maxCacheEntries) {
    const oldest = windowCache.keys().next()
    if (oldest.done) break
    windowCache.delete(oldest.value)
  }
  windowCache.set(tenantId, { expiresAt: now + CHANGE_FREEZE_CACHE_TTL_MS, value })
}

function storeFallbackWindow(tenantId: string, window: ChangeFreezeWindow): void {
  const existing = declaredWindowsByTenant.get(tenantId)
  if (!existing && declaredWindowsByTenant.size >= CHANGE_FREEZE_LIMITS.maxFallbackTenants) {
    throw new ChangeFreezeCapacityError('tenants')
  }
  if (existing && existing.size >= CHANGE_FREEZE_LIMITS.maxFallbackWindowsPerTenant) {
    throw new ChangeFreezeCapacityError('windows')
  }
  const tenantWindows = existing ?? new Map<string, ChangeFreezeWindow>()
  tenantWindows.set(window.id, window)
  declaredWindowsByTenant.set(tenantId, tenantWindows)
}

interface StoredChangeFreezeWindow extends ChangeFreezeWindow {
  type: typeof CHANGE_FREEZE_DOCUMENT_TYPE
  tenantId: string
  ttl: -1
}

function validDate(value: string): boolean {
  return Number.isFinite(Date.parse(value))
}

function parseConfiguredWindows(): ChangeFreezeWindow[] {
  const raw = process.env.CHANGE_FREEZE_WINDOWS_JSON
  if (!raw) return []

  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const window = entry as Partial<ChangeFreezeWindow>
      if (!window.id || !window.name || !window.start || !window.end) return []
      if (!validDate(window.start) || !validDate(window.end)) return []
      return [{
        id: window.id,
        name: window.name,
        start: new Date(window.start).toISOString(),
        end: new Date(window.end).toISOString(),
        reason: window.reason,
        createdAt: window.createdAt && validDate(window.createdAt)
          ? new Date(window.createdAt).toISOString()
          : new Date(window.start).toISOString(),
        createdBy: window.createdBy,
      }]
    })
  } catch {
    return []
  }
}

function toStoredWindow(window: ChangeFreezeWindow, tenantId: string): StoredChangeFreezeWindow {
  return {
    ...window,
    type: CHANGE_FREEZE_DOCUMENT_TYPE,
    tenantId,
    ttl: -1,
  }
}

function dedupeWindows(windows: ChangeFreezeWindow[]): ChangeFreezeWindow[] {
  return Array.from(
    windows.reduce((map, window) => map.set(window.id, window), new Map<string, ChangeFreezeWindow>()).values(),
  ).sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
}

async function readPersistedWindows(tenantId: string): Promise<ChangeFreezeWindow[]> {
  if (!isCosmosConfigured()) return []
  const { auditContainer } = getCosmosContainersReadOnly()
  const response = await auditContainer.items
    .query<StoredChangeFreezeWindow>(
      {
        // Quote JSON keys and reserved property names without changing the returned window shape.
        query: `
          SELECT VALUE {
            "id": c.id,
            "name": c.name,
            "start": c["start"],
            "end": c["end"],
            "reason": c.reason,
            "createdAt": c.createdAt,
            "createdBy": c.createdBy
          }
          FROM c
          WHERE c.type = @type AND c.tenantId = @tenantId
          ORDER BY c["start"] ASC
        `,
        parameters: [
          { name: '@type', value: CHANGE_FREEZE_DOCUMENT_TYPE },
          { name: '@tenantId', value: tenantId },
        ],
      },
      { partitionKey: tenantId, maxItemCount: 100 },
    )
    .fetchAll()
  return response.resources
}

export async function listChangeFreezeWindows(context?: AuthorizedTenantContext): Promise<ChangeFreezeWindow[]> {
  const { tenantId } = await requireAuthorizedTenant('audit.view', context)
  return listWindowsForTenant(tenantId)
}

async function listWindowsForTenant(activeTenantId: string): Promise<ChangeFreezeWindow[]> {
  const cached = windowCache.get(activeTenantId)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  const persisted = await readPersistedWindows(activeTenantId)
  const inMemory = isCosmosConfigured() ? undefined : declaredWindowsByTenant.get(activeTenantId)
  const value = dedupeWindows([
    ...parseConfiguredWindows(),
    ...persisted,
    ...(inMemory ? inMemory.values() : []),
  ])
  setWindowCache(activeTenantId, value)
  return value
}

export async function getActiveChangeFreezeWindows(at: Date = new Date(), context?: AuthorizedTenantContext): Promise<ChangeFreezeWindow[]> {
  const windows = await listChangeFreezeWindows(context)
  return activeWindows(windows, at)
}

function activeWindows(windows: ChangeFreezeWindow[], at: Date): ChangeFreezeWindow[] {
  const time = at.getTime()
  return windows.filter((window) => {
    const start = Date.parse(window.start)
    const end = Date.parse(window.end)
    return Number.isFinite(start) && Number.isFinite(end) && start <= time && time <= end
  })
}

/** Internal security-audit enrichment only. Never returns tenant window contents. */
export async function getChangeFreezeAuditDetails(tenantId: string, at: Date): Promise<Record<string, unknown>> {
  const windows = activeWindows(await listWindowsForTenant(tenantId), at)
  return windows.length ? {
    changeFreezeOverride: true,
    changeFreezeWindowIds: windows.map((window) => window.id),
    changeFreezeWindowCount: windows.length,
  } : {}
}

export async function declareChangeFreezeWindow(input: {
  name: string
  start: string
  end: string
  reason?: string
}, context?: AuthorizedTenantContext): Promise<ChangeFreezeWindow> {
  const { tenantId, userId } = await requireAuthorizedTenant('portal.write', context)
  const parsed = ChangeFreezeWindowInputSchema.safeParse(input)
  if (!parsed.success) throw new Error('Invalid change freeze window')
  const start = new Date(parsed.data.start)
  const end = new Date(parsed.data.end)
  const window: ChangeFreezeWindow = {
    id: randomUUID(),
    name: parsed.data.name,
    start: start.toISOString(),
    end: end.toISOString(),
    reason: parsed.data.reason,
    createdAt: new Date().toISOString(),
    createdBy: userId,
  }
  windowCache.delete(tenantId)
  if (isCosmosConfigured()) {
    const { auditContainer } = await getCosmosContainers()
    await auditContainer.items.upsert(toStoredWindow(window, tenantId))
  } else {
    storeFallbackWindow(tenantId, window)
  }
  return window
}

export type RemoveChangeFreezeResult = 'removed' | 'not-found' | 'configured'

/**
 * Removes a declared window. Only documents typed as change-freeze windows are
 * deletable: the audit container also holds immutable audit records, so an ID
 * that resolves to anything else is reported as not found and never touched.
 * Windows supplied through `CHANGE_FREEZE_WINDOWS_JSON` are managed by
 * configuration and cannot be removed here.
 */
export async function removeChangeFreezeWindow(
  id: string,
  context?: AuthorizedTenantContext,
): Promise<RemoveChangeFreezeResult> {
  const { tenantId } = await requireAuthorizedTenant('portal.write', context)
  if (parseConfiguredWindows().some((window) => window.id === id)) return 'configured'

  windowCache.delete(tenantId)
  if (!isCosmosConfigured()) {
    return declaredWindowsByTenant.get(tenantId)?.delete(id) ? 'removed' : 'not-found'
  }

  const { auditContainer } = await getCosmosContainers()
  const item = auditContainer.item(id, tenantId)
  const { resource } = await item.read<StoredChangeFreezeWindow>()
  if (!resource || resource.type !== CHANGE_FREEZE_DOCUMENT_TYPE || resource.tenantId !== tenantId) {
    return 'not-found'
  }
  await item.delete()
  return 'removed'
}