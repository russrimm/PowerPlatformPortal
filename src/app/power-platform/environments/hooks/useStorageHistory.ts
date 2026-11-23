/**
 * Custom hook for managing storage history.
 *
 * History is persisted in localStorage so it survives page refreshes and
 * accumulates day-over-day without any server-side file storage (which is
 * unreliable in serverless/multi-process deployments).
 */

import { useEffect, useRef, useState } from 'react'
import { safeJsonParse } from '@/lib/safeJson'

const LOCAL_STORAGE_KEY = 'pp_storage_history_v2'
const MAX_DAYS_TO_KEEP = 90

interface StorageEntry {
  date: string
  envName: string
  database: number | null
  log: number | null
  file: number | null
}

interface PersistedHistory {
  environments: Record<string, StorageEntry[]>
}

function isStorageEntry(value: unknown): value is StorageEntry {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v.date === 'string'
    && typeof v.envName === 'string'
    && (typeof v.database === 'number' || v.database === null)
    && (typeof v.log === 'number' || v.log === null)
    && (typeof v.file === 'number' || v.file === null)
}

function isPersistedHistory(value: unknown): value is PersistedHistory {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (!v.environments || typeof v.environments !== 'object' || Array.isArray(v.environments)) return false
  for (const entries of Object.values(v.environments as Record<string, unknown>)) {
    if (!Array.isArray(entries) || !entries.every(isStorageEntry)) return false
  }
  return true
}

function loadFromLocalStorage(): PersistedHistory {
  return safeJsonParse(localStorage.getItem(LOCAL_STORAGE_KEY), isPersistedHistory)
    ?? { environments: {} }
}

function saveToLocalStorage(data: PersistedHistory): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data))
  } catch {
    // Quota exceeded or private browsing — silently ignore
  }
}

function pruneOldEntries(entries: StorageEntry[]): StorageEntry[] {
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - MAX_DAYS_TO_KEEP)
  const cutoffStr = cutoff.toISOString().slice(0, 10)
  return entries.filter((e) => e.date >= cutoffStr)
}

/**
 * Accumulates daily storage snapshots in localStorage and returns them
 * keyed by environment ID.  Data starts accumulating from the first page
 * load — the chart will appear once snapshots exist for at least 2 different
 * calendar days.
 */
export function useStorageHistory(environmentsData: any) {
  const [storageHistory, setStorageHistory] = useState<Record<string, StorageEntry[]>>({})
  const lastLoggedHashRef = useRef<string | null>(null)

  // On mount: hydrate state from localStorage
  useEffect(() => {
    const persisted = loadFromLocalStorage()
    if (Object.keys(persisted.environments).length > 0) {
      setStorageHistory(persisted.environments)
    }
  }, [])

  // When environments data changes: log today's snapshot and update state
  useEffect(() => {
    if (!environmentsData?.value || !Array.isArray(environmentsData.value)) return

    // Stable hash to avoid redundant writes on reference-only changes
    const dataHash = `${environmentsData.value.length}-${String(environmentsData.value[0]?.name || '')}`
    if (dataHash === lastLoggedHashRef.current) return
    lastLoggedHashRef.current = dataHash

    const today = new Date().toISOString().slice(0, 10)
    const persisted = loadFromLocalStorage()

    for (const env of environmentsData.value) {
      if (!Array.isArray(env.properties?.capacity)) continue
      const envId: string = env.name || env.id
      if (!envId) continue

      const storageData: { database: number | null; log: number | null; file: number | null } = {
        database: null,
        log: null,
        file: null,
      }
      for (const cap of env.properties.capacity) {
        const type = String(cap.capacityType || '').toLowerCase()
        const actual = Number(cap.actualConsumption) || 0
        if (type.includes('database')) storageData.database = actual
        else if (type.includes('log')) storageData.log = actual
        else if (type.includes('file')) storageData.file = actual
      }

      if (!persisted.environments[envId]) {
        persisted.environments[envId] = []
      }

      const newEntry: StorageEntry = {
        date: today,
        envName: env.properties?.displayName || env.properties?.friendlyName || 'Unknown',
        ...storageData,
      }

      const existingIdx = persisted.environments[envId].findIndex((e) => e.date === today)
      if (existingIdx >= 0) {
        persisted.environments[envId][existingIdx] = newEntry
      } else {
        persisted.environments[envId].push(newEntry)
      }

      persisted.environments[envId] = pruneOldEntries(persisted.environments[envId])
    }

    saveToLocalStorage(persisted)
    // Immediately update state so today's snapshot is visible right away
    setStorageHistory({ ...persisted.environments })
  }, [environmentsData])

  return storageHistory
}

