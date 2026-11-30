import type { NextRequest } from 'next/server'
/**
 * Storage History API
 *
 * Tracks historical storage consumption data for Power Platform environments.
 *
 * History is kept per signed-in tenant. The file lives in a directory named for the
 * tenant that `authorizeTenant` verified, so one tenant never reads or overwrites
 * another tenant's snapshots. A history file written before tenant scoping existed
 * cannot be attributed to a tenant and is not read.
 *
 * IMPORTANT: In hosted environments, filesystem storage may be ephemeral.
 * The /tmp directory is ephemeral and cleared between deployments/cold starts.
 * Set PORTAL_STORAGE_HISTORY_DIR to a persistent, private directory to keep history.
 * For shared or multi-instance hosting, consider using:
 * - Azure Cache for Redis
 * - External database (PostgreSQL, MongoDB, etc.)
 * - External storage (Azure Blob, S3, etc.)
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientErrorResponse } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { StorageHistoryBodySchema } from '@/lib/schemas/power-platform-writes'

const MAX_DAYS = 365
const DEFAULT_DAYS = 30
const MAX_ENTRIES_PER_ENVIRONMENT = 90
// Environment IDs become object keys; these would address built-in members instead.
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

// Persist outside the workspace to avoid dev file-watch refresh loops.
function storageFileFor(tenantId: string): string {
  const root = process.env.PORTAL_STORAGE_HISTORY_DIR || path.join(os.tmpdir(), 'power-platform-portal')
  return path.join(root, tenantId.toLowerCase(), 'storage-history.json')
}

interface StorageEntry {
  date: string
  envName: string
  database: number | null
  log: number | null
  file: number | null
}

interface StorageHistory {
  environments: Record<string, StorageEntry[]>
}

interface StorageSnapshot {
  envId: string
  envName?: string
  database?: number | null
  log?: number | null
  file?: number | null
}

// Load existing storage history from file
async function loadHistory(file: string): Promise<StorageHistory> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<StorageHistory> | null
    const environments = parsed && typeof parsed.environments === 'object' && parsed.environments ? parsed.environments : {}
    return {
      environments: Object.fromEntries(
        Object.entries(environments).filter(([id, entries]) => !UNSAFE_KEYS.has(id) && Array.isArray(entries)),
      ),
    }
  } catch {
    // File doesn't exist or is invalid - return empty structure
    return { environments: {} }
  }
}

// Save storage history to file; the rename keeps a crash from leaving a truncated file.
async function saveHistory(file: string, data: StorageHistory) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const staging = `${file}.${process.pid}.tmp`
  await fs.writeFile(staging, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(staging, file)
}

// Serializes read-modify-write cycles in this process so concurrent snapshots are not lost.
let writeQueue: Promise<unknown> = Promise.resolve()
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task)
  writeQueue = run.catch(() => undefined)
  return run
}

// Records today's snapshots and returns how many environments gained a new day.
function applySnapshots(history: StorageHistory, snapshots: StorageSnapshot[], today: string): number {
  let addedCount = 0

  for (const { envId, envName, database, log, file } of snapshots) {
    if (!envId || UNSAFE_KEYS.has(envId)) continue

    const entries = Object.hasOwn(history.environments, envId) ? history.environments[envId] : []
    const newEntry: StorageEntry = {
      date: today,
      envName: envName || 'Unknown',
      database: database ?? null,
      log: log ?? null,
      file: file ?? null,
    }

    const existingIndex = entries.findIndex(entry => entry.date === today)
    if (existingIndex >= 0) {
      entries[existingIndex] = newEntry
    } else {
      entries.push(newEntry)
      addedCount++
    }

    // Keep only the most recent days per environment to prevent file bloat
    entries.sort((a, b) => b.date.localeCompare(a.date))
    history.environments[envId] = entries.slice(0, MAX_ENTRIES_PER_ENVIRONMENT)
  }

  return addedCount
}

function tenantFailure(error: unknown): Response | null {
  if (!(error instanceof TenantAccessError)) return null
  return new Response(
    JSON.stringify({ error: error.status === 401 ? 'Unauthorized' : 'You do not have access to this tenant.' }),
    { status: error.status, headers: { 'Content-Type': 'application/json' } },
  )
}

function parseDays(raw: string | null): number {
  const days = Number.parseInt(raw || '', 10)
  return Number.isFinite(days) ? Math.min(Math.max(days, 1), MAX_DAYS) : DEFAULT_DAYS
}

// GET: Retrieve this tenant's storage history for one or all environments
export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { tenantId } = await authorizeTenant('portal.read')
    const { searchParams } = new URL(req.url)
    const envId = searchParams.get('envId')
    const days = parseDays(searchParams.get('days'))

    const history = await loadHistory(storageFileFor(tenantId))

    // Filter to requested days
    const cutoffDate = new Date()
    cutoffDate.setDate(cutoffDate.getDate() - days)
    const inWindow = (entries: StorageEntry[]) => entries.filter(entry => new Date(entry.date) >= cutoffDate)

    if (envId) {
      // Return history for specific environment
      const envHistory = Object.hasOwn(history.environments, envId) ? history.environments[envId] : []

      return new Response(JSON.stringify({ envId, data: inWindow(envHistory) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Return history for all environments (filtered by days)
    const filtered: Record<string, StorageEntry[]> = {}
    for (const [id, entries] of Object.entries(history.environments)) {
      filtered[id] = inWindow(entries)
    }

    return new Response(JSON.stringify({ environments: filtered }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  } catch (err) {
    const denied = tenantFailure(err)
    if (denied) return denied
    console.error('Error retrieving storage history:', err)
    return toClientErrorResponse(err, { fallback: "Request failed", status: 500 })
  }
}

// POST: Log storage snapshot for one or more environments
export async function POST(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const auditBase = {
    request: req,
    session,
    operation: 'power_platform.storage_history.append',
    service: 'power-platform' as const,
    targetType: 'storage-history-file',
  }

  try {
    const parsedBody = StorageHistoryBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const { snapshots } = parsedBody.data

    const { tenantId } = await authorizeTenant('portal.write')
    const storageFile = storageFileFor(tenantId)
    const today = new Date().toISOString().split('T')[0] // YYYY-MM-DD

    const { addedCount, saveError } = await serialized(async () => {
      const history = await loadHistory(storageFile)
      const added = applySnapshots(history, snapshots, today)
      try {
        await saveHistory(storageFile, history)
        return { addedCount: added, saveError: null }
      } catch (error) {
        return { addedCount: added, saveError: error }
      }
    })

    if (saveError) {
      // If we can't save (e.g., read-only filesystem), don't fail the request, but
      // audit it as a failure: the request returns 200 although nothing was durably written.
      await logSensitiveActionFailure({
        ...auditBase,
        error: saveError,
        details: { snapshotCount: snapshots.length, addedCount, persisted: false },
      })
      return new Response(JSON.stringify({
        success: true,
        message: `Logged ${snapshots.length} snapshot(s), ${addedCount} new entries added (persistence unavailable in this environment)`,
        warning: 'History data is not persisted and will be lost on restart'
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    await logSensitiveActionSuccess({
      ...auditBase,
      details: { snapshotCount: snapshots.length, addedCount, persisted: true },
    })
    return new Response(JSON.stringify({
      success: true,
      message: `Logged ${snapshots.length} snapshot(s), ${addedCount} new entries added`
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  } catch (err) {
    const tenantDenied = tenantFailure(err)
    if (tenantDenied) return tenantDenied
    await logSensitiveActionFailure({ ...auditBase, error: err })
    return toClientErrorResponse(err, { fallback: "Request failed", status: 500 })
  }
}
