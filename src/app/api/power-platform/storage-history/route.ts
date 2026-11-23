import type { NextRequest } from 'next/server'
/**
 * Storage History API
 * 
 * Tracks historical storage consumption data for Power Platform environments.
 * 
 * IMPORTANT: In hosted environments, filesystem storage may be ephemeral.
 * The /tmp directory is ephemeral and cleared between deployments/cold starts.
 * For persistent storage, consider using:
 * - Azure Cache for Redis
 * - External database (PostgreSQL, MongoDB, etc.)
 * - External storage (Azure Blob, S3, etc.)
 * 
 * Current implementation stores data in /tmp (hosted) or ./tmp (local dev).
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientErrorResponse } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { StorageHistoryBodySchema } from '@/lib/schemas/power-platform-writes'

const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true';

// Persist outside the workspace to avoid dev file-watch refresh loops.
const STORAGE_DIR = process.env.PORTAL_STORAGE_HISTORY_DIR || path.join(os.tmpdir(), 'portalofportals')
const STORAGE_FILE = path.join(STORAGE_DIR, 'storage-history.json')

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

// Ensure tmp directory exists
async function ensureDir() {
  try {
    await fs.mkdir(path.dirname(STORAGE_FILE), { recursive: true })
  } catch (err) {
    // Silently handle - /tmp exists in hosted environments, and we create it locally
    if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
      // console.error('[Storage API] Failed to create directory:', err)
    }
  }
}

// Load existing storage history from file
async function loadHistory(): Promise<StorageHistory> {
  try {
    const content = await fs.readFile(STORAGE_FILE, 'utf8')
    return JSON.parse(content) as StorageHistory
  } catch {
    // File doesn't exist or is invalid - return empty structure
    return { environments: {} }
  }
}

// Save storage history to file
async function saveHistory(data: StorageHistory) {
  await ensureDir()
  const dataStr = JSON.stringify(data, null, 2)
  if (enableApiLogging) {
    // console.log('[Storage API] Saving to:', STORAGE_FILE)
  }
  await fs.writeFile(STORAGE_FILE, dataStr, 'utf8')
  if (enableApiLogging) {
    // console.log('[Storage API] File saved successfully')
  }
}

// GET: Retrieve storage history for one or all environments
export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url)
    const envId = searchParams.get('envId')
    const days = parseInt(searchParams.get('days') || '30', 10)

    const history = await loadHistory()

    if (envId) {
      // Return history for specific environment
      const envHistory = history.environments[envId] || []
      
      // Filter to requested days
      const cutoffDate = new Date()
      cutoffDate.setDate(cutoffDate.getDate() - days)
      const filtered = envHistory.filter(entry => new Date(entry.date) >= cutoffDate)
      
      return new Response(JSON.stringify({ envId, data: filtered }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    } else {
      // Return history for all environments (filtered by days)
      const cutoffDate = new Date()
      cutoffDate.setDate(cutoffDate.getDate() - days)
      
      const filtered: Record<string, StorageEntry[]> = {}
      for (const [id, entries] of Object.entries(history.environments)) {
        filtered[id] = entries.filter(entry => new Date(entry.date) >= cutoffDate)
      }
      
      return new Response(JSON.stringify({ environments: filtered }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
  } catch (err) {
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
    if (enableApiLogging) {
      // console.log('[Storage API] Received POST request with body:', JSON.stringify(parsedBody.data, null, 2))
    }
    const { snapshots } = parsedBody.data
    if (enableApiLogging) {
      // console.log('[Storage API] Processing', snapshots.length, 'snapshots')
    }

    const history = await loadHistory()
    const today = new Date().toISOString().split('T')[0] // YYYY-MM-DD

    let addedCount = 0

    for (const snapshot of snapshots) {
      const { envId, envName, database, log, file } = snapshot
      
      if (!envId) continue

      // Initialize array for this environment if needed
      if (!history.environments[envId]) {
        history.environments[envId] = []
      }

      // Check if we already have an entry for today
      const existingIndex = history.environments[envId].findIndex(
        entry => entry.date === today
      )

      const newEntry: StorageEntry = {
        date: today,
        envName: envName || 'Unknown',
        database: database ?? null,
        log: log ?? null,
        file: file ?? null
      }

      if (existingIndex >= 0) {
        // Update existing entry for today
        history.environments[envId][existingIndex] = newEntry
      } else {
        // Add new entry
        history.environments[envId].push(newEntry)
        addedCount++
      }

      // Keep only last 90 days of data per environment to prevent file bloat
      history.environments[envId].sort((a, b) => b.date.localeCompare(a.date))
      if (history.environments[envId].length > 90) {
        history.environments[envId] = history.environments[envId].slice(0, 90)
      }
    }

    // Attempt to save history (will succeed on /tmp in hosted environments, but data is ephemeral)
    try {
      await saveHistory(history);
      if (enableApiLogging) {
        // console.log('[Storage API] Successfully saved history to file')
      }
    } catch (saveErr) {
      // If we can't save (e.g., read-only filesystem), log but don't fail the request
      // This allows the API to still return success even if persistence fails
      // console.warn('[Storage API] Could not persist history file (non-fatal):', saveErr.message)
      // Partial success: the request returns 200 but nothing was durably written, so
      // this must be audited as a failure rather than swallowed behind the 200.
      await logSensitiveActionFailure({
        ...auditBase,
        error: saveErr,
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
    // console.error('[Storage API] Error logging storage history:', err)
    // console.error('[Storage API] Error stack:', err.stack)
    await logSensitiveActionFailure({ ...auditBase, error: err })
    return toClientErrorResponse(err, { fallback: "Request failed", status: 500 })
  }
}
