import 'server-only'

import os from 'os'
import path from 'path'

import { readJsonFile, writeJsonFileAtomic } from '@/lib/fileStore'

/**
 * Per-tenant environment storage trend history.
 *
 * One JSON file per signed-in tenant, in a directory named for the tenant that
 * `authorizeTenant` verified, so one tenant never reads or overwrites another
 * tenant's snapshots. Single-writer: concurrent writes are serialized inside
 * this process only.
 *
 * The default location is the operating system's temporary directory, which
 * many hosts clear on restart or redeploy. Set `PORTAL_STORAGE_HISTORY_DIR` to a
 * persistent, private directory to keep history.
 */

export const MAX_ENTRIES_PER_ENVIRONMENT = 90
// Environment IDs become object keys; these would address built-in members instead.
export const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export interface StorageEntry {
  date: string
  envName: string
  database: number | null
  log: number | null
  file: number | null
}

export interface StorageHistory {
  environments: Record<string, StorageEntry[]>
}

export interface StorageSnapshot {
  envId: string
  envName?: string
  database?: number | null
  log?: number | null
  file?: number | null
}

/** Where history is kept, and whether that location is one the host may clear. */
export function storageHistoryRoot(env: NodeJS.ProcessEnv = process.env): { dir: string; ephemeral: boolean } {
  const configured = env.PORTAL_STORAGE_HISTORY_DIR
  return configured
    ? { dir: configured, ephemeral: false }
    : { dir: path.join(os.tmpdir(), 'power-platform-portal'), ephemeral: true }
}

// Persist outside the workspace to avoid dev file-watch refresh loops.
export function storageFileFor(tenantId: string): string {
  return path.join(storageHistoryRoot().dir, tenantId.toLowerCase(), 'storage-history.json')
}

/**
 * This tenant's history. A missing file is empty history. A file that cannot be
 * read or parsed throws a `FileStoreError`: treating it as empty would hide an
 * outage and let the next snapshot replace the real history.
 */
export async function loadHistory(file: string): Promise<StorageHistory> {
  const parsed = (await readJsonFile(file)) as Partial<StorageHistory> | null | undefined
  const environments = parsed && typeof parsed.environments === 'object' && parsed.environments ? parsed.environments : {}
  return {
    environments: Object.fromEntries(
      Object.entries(environments).filter(([id, entries]) => !UNSAFE_KEYS.has(id) && Array.isArray(entries)),
    ),
  }
}

// The rename inside writeJsonFileAtomic keeps a crash from leaving a truncated file.
export async function saveHistory(file: string, data: StorageHistory): Promise<void> {
  await writeJsonFileAtomic(file, data, { indent: 2 })
}

// Serializes read-modify-write cycles in this process so concurrent snapshots are not lost.
let writeQueue: Promise<unknown> = Promise.resolve()
export function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task)
  writeQueue = run.catch(() => undefined)
  return run
}

// Records today's snapshots and returns how many environments gained a new day.
export function applySnapshots(history: StorageHistory, snapshots: StorageSnapshot[], today: string): number {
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
