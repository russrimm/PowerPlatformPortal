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

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { FileStoreError } from '@/lib/fileStore'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientErrorResponse } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import {
  applySnapshots,
  loadHistory,
  saveHistory,
  serialized,
  storageFileFor,
  type StorageEntry,
} from '@/lib/power-platform/storageHistoryStore.server'
import { StorageHistoryBodySchema } from '@/lib/schemas/power-platform-writes'

const MAX_DAYS = 365
const DEFAULT_DAYS = 30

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
    // An unreadable history must not look like an empty one.
    if (err instanceof FileStoreError) {
      console.error(`Storage history is unreadable (${err.reason})`)
      return new Response(JSON.stringify({
        error: 'Storage history could not be read on this server.',
        reason: err.reason,
      }), { status: 503, headers: { 'Content-Type': 'application/json' } })
    }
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
      // Never write over a history that could not be read; that would replace it with this one snapshot.
      let history
      try {
        history = await loadHistory(storageFile)
      } catch (error) {
        return { addedCount: 0, saveError: error }
      }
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
      const unreadable = saveError instanceof FileStoreError
      return new Response(JSON.stringify({
        success: true,
        persisted: false,
        message: unreadable
          ? `Received ${snapshots.length} snapshot(s); the existing history could not be read, so nothing was recorded`
          : `Logged ${snapshots.length} snapshot(s), ${addedCount} new entries added (persistence unavailable in this environment)`,
        warning: unreadable
          ? 'Existing history is unreadable and was left unchanged; these snapshots were not saved'
          : 'History data is not persisted and will be lost on restart'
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
      persisted: true,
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
