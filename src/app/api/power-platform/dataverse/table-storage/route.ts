import { NextRequest, NextResponse } from 'next/server'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { isCacheableKey, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { logger } from '@/lib/logger'
import { EntitlementInsightError, getEnvironmentResources } from '@/lib/power-platform/entitlementInsight'
import { isValidDataverseUrl } from '@/lib/validators'

/**
 * GET /api/power-platform/dataverse/table-storage
 *   ?environmentId=<environment GUID>          (optional — enables the licensing source)
 *   &instanceUrl=https://org.crm.dynamics.com  (optional — enables the record-count fallback)
 *
 * Returns the Dataverse tables of a single environment ranked by size.
 *
 * There are two possible sources, tried in order:
 *
 * 1. The documented Power Platform Licensing "Entitlement Insight" API
 *    (`GET https://api.powerplatform.com/licensing/entitlements/{Database|File|Log}/environments/{id}/resources`,
 *    via `@/lib/power-platform/entitlementInsight.ts`) — the only source of
 *    true per-table megabytes. This route previously called the undocumented
 *    `licensing.powerplatform.microsoft.com/v2.0` host for the same data; that
 *    host is no longer used anywhere in this app. The `Database`/`File`/`Log`
 *    entitlement IDs are carried over unchanged from the legacy surface —
 *    Microsoft's public docs do not enumerate entitlement IDs, so this is
 *    unverified against a live tenant. The route already treats any failure
 *    here (wrong entitlement ID included) as expected and degrades to source 2.
 *
 * 2. `RetrieveTotalRecordCount` on the environment's own Dataverse Web API.
 *    Fully documented, works with the portal's ordinary delegated Dataverse
 *    token, but returns **row counts, not bytes**. Row count is a good size
 *    proxy for ranking, and the response flags which source was used so the UI
 *    can label it honestly.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/entitlement-insight
 */

const ENTITLEMENT_INSIGHT_LOOKBACK_DAYS = 3
const RECORD_COUNT_BATCH = 50
const RECORD_COUNT_CONCURRENCY = 4
const CACHE_TTL_MS = 10 * 60 * 1000

type StorageCategory = 'Database' | 'File' | 'Log'
const CATEGORIES: StorageCategory[] = ['Database', 'File', 'Log']

export interface TableStorageRow {
  /** Dataverse logical name where it could be resolved, otherwise the raw resource id. */
  name: string
  displayName: string
  /** Megabytes. Zero when the source is record counts. */
  database: number
  file: number
  log: number
  total: number
  /** Row count when known. */
  recordCount: number | null
  isCustom: boolean | null
}

interface TableStorageResponse {
  source: 'licensing' | 'recordCount'
  unit: 'MB' | 'records'
  tables: TableStorageRow[]
  note: string
  /** Why the licensing source was skipped, when it was. */
  degradedReason?: string
}

const cache = new Map<string, { data: TableStorageResponse; expiresAt: number }>()

function readCache(key: string): TableStorageResponse | null {
  const entry = cache.get(key)
  if (!entry) return null
  if (entry.expiresAt > Date.now()) return entry.data
  cache.delete(key)
  return null
}

function writeCache(key: string, data: TableStorageResponse) {
  // An empty result is almost always a transient upstream failure; caching it
  // would make the user's immediate retry useless for the next ten minutes.
  if (data.tables.length === 0) return
  if (!isCacheableKey(key)) return
  cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS })
}

/** BAP environment ids arrive either bare or as a full ARM-style path. */
function normalizeEnvironmentId(value: string): string {
  return value.trim().split('/').filter(Boolean).pop() ?? value.trim()
}

/**
 * BAP environment names are usually GUIDs, but the tenant's default environment
 * is `Default-<tenantGuid>`, so a plain GUID check would reject it.
 */
const ENVIRONMENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** `AnnotationBase` -> `annotation`, so licensing rows join to Dataverse metadata. */
function toLogicalName(resourceId: string): string {
  const trimmed = resourceId.trim()
  const withoutBase = trimmed.replace(/Base$/i, '')
  return (withoutBase || trimmed).toLowerCase()
}

// ---------------------------------------------------------------------------
// Source 1 - Entitlement Insight API (true megabytes per table)
// ---------------------------------------------------------------------------

/** yyyy-MM-dd, UTC. */
function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/**
 * Fetch one storage category's per-table consumption for an environment.
 *
 * The documented API is a date-ranged query, not a give-me-current-state
 * call, so a short lookback window is requested and, since a resource can
 * appear more than once across that window, only the most recently
 * refreshed row per resource ID is kept.
 */
async function fetchEntitlementCategory(
  environmentId: string,
  category: StorageCategory
): Promise<Map<string, number>> {
  const consumption = new Map<string, number>()
  const latestRefreshedAt = new Map<string, string>()

  const toDate = new Date()
  const fromDate = new Date(toDate)
  fromDate.setUTCDate(fromDate.getUTCDate() - ENTITLEMENT_INSIGHT_LOOKBACK_DAYS)

  let continuationToken: string | undefined
  let nextPage: string | undefined
  let page = 0
  const maxPages = 50

  do {
    const response = await getEnvironmentResources(category, environmentId, {
      fromDate: isoDate(fromDate),
      toDate: isoDate(toDate),
      continuationToken,
      nextPage,
    })

    for (const snapshot of response.value ?? []) {
      for (const resource of snapshot.resources ?? []) {
        if (!resource.resourceId) continue
        const key = toLogicalName(resource.resourceId)
        const refreshedAt = resource.lastRefreshedDate ?? ''
        const seenAt = latestRefreshedAt.get(key)
        if (seenAt && seenAt > refreshedAt) continue

        latestRefreshedAt.set(key, refreshedAt)
        const consumed = Number(resource.consumed ?? 0)
        if (Number.isFinite(consumed)) consumption.set(key, consumed)
      }
    }

    continuationToken = response.continuationtoken || undefined
    nextPage = response.nextPage
    page += 1
  } while ((continuationToken || nextPage) && page < maxPages)
  if (continuationToken || nextPage) throw new EntitlementInsightError(502, 'Table storage inventory exceeded its page limit')

  return consumption
}

// ---------------------------------------------------------------------------
// Source 2 — Dataverse record counts (documented fallback)
// ---------------------------------------------------------------------------

interface EntityDefinition {
  LogicalName?: string
  IsCustomEntity?: boolean
  IsLogicalEntity?: boolean
  DataProviderId?: string | null
  DisplayName?: {
    LocalizedLabels?: Array<{ Label?: string }>
    UserLocalizedLabel?: { Label?: string }
  }
}

interface TableMetadata {
  logicalName: string
  displayName: string
  isCustom: boolean
}

async function fetchEntityDefinitions(
  instanceUrl: string,
  token: string
): Promise<Map<string, TableMetadata>> {
  const url = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/EntityDefinitions?$select=LogicalName,IsCustomEntity,IsLogicalEntity,DataProviderId,DisplayName`

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
  })

  if (!response.ok) {
    throw new Error(`EntityDefinitions request failed with HTTP ${response.status}`)
  }

  const payload = (await response.json()) as { value?: EntityDefinition[] }
  const definitions = Array.isArray(payload.value) ? payload.value : []

  const map = new Map<string, TableMetadata>()
  for (const definition of definitions) {
    const logicalName = definition.LogicalName
    if (!logicalName) continue
    // Virtual and logical tables are not physically stored and fault
    // RetrieveTotalRecordCount, so they are excluded outright.
    if (definition.IsLogicalEntity) continue
    if (definition.DataProviderId) continue

    map.set(logicalName.toLowerCase(), {
      logicalName,
      displayName:
        definition.DisplayName?.UserLocalizedLabel?.Label ||
        definition.DisplayName?.LocalizedLabels?.[0]?.Label ||
        logicalName,
      isCustom: definition.IsCustomEntity === true,
    })
  }

  return map
}

async function retrieveRecordCounts(
  instanceUrl: string,
  token: string,
  logicalNames: string[]
): Promise<Map<string, number>> {
  const base = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/RetrieveTotalRecordCount`
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
  }
  const counts = new Map<string, number>()

  // A single unsupported table faults the whole call, so failing batches are
  // bisected and only the individual offenders are dropped. Anything that is
  // not a caller fault (throttling, expired token, outage) is rethrown instead,
  // so a transient failure never masquerades as "this org has no tables".
  async function runBatch(names: string[]): Promise<void> {
    if (names.length === 0) return

    const encoded = encodeURIComponent(JSON.stringify(names))
    const response = await fetch(`${base}(EntityNames=@p1)?@p1=${encoded}`, { headers })

    if (!response.ok) {
      const isCallerFault = response.status === 400 || response.status === 404
      if (!isCallerFault) {
        throw new Error(`RetrieveTotalRecordCount failed with HTTP ${response.status}`)
      }
      if (names.length === 1) {
        logger.debug('[Dataverse Table Storage] Skipping table without a record count:', names[0])
        return
      }
      const mid = Math.floor(names.length / 2)
      await runBatch(names.slice(0, mid))
      await runBatch(names.slice(mid))
      return
    }

    // The Web API serialises the response dictionary as a .NET collection —
    // `{ Count, IsReadOnly, Keys: [...], Values: [...] }` — but tolerate a plain
    // object map too, since this shape is not contractually guaranteed.
    const payload = (await response.json()) as {
      EntityRecordCountCollection?: {
        Keys?: unknown
        Values?: unknown
        [key: string]: unknown
      }
    }
    const collection = payload.EntityRecordCountCollection
    if (!collection) return

    const keys = collection.Keys
    const values = collection.Values
    if (Array.isArray(keys) && Array.isArray(values)) {
      const length = Math.min(keys.length, values.length)
      for (let i = 0; i < length; i += 1) {
        const name = keys[i]
        const numeric = Number(values[i])
        if (typeof name === 'string' && Number.isFinite(numeric)) {
          counts.set(name.toLowerCase(), numeric)
        }
      }
      return
    }

    for (const [name, count] of Object.entries(collection)) {
      if (name === 'Count' || name === 'IsReadOnly') continue
      const numeric = Number(count)
      if (Number.isFinite(numeric)) counts.set(name.toLowerCase(), numeric)
    }
  }

  const batches: string[][] = []
  for (let i = 0; i < logicalNames.length; i += RECORD_COUNT_BATCH) {
    batches.push(logicalNames.slice(i, i + RECORD_COUNT_BATCH))
  }

  // A few in flight keeps a thousand-table org well under the route timeout
  // without tripping Dataverse's per-user concurrency limits.
  let cursor = 0
  const workers = Array.from({ length: Math.min(RECORD_COUNT_CONCURRENCY, batches.length) }, async () => {
    while (cursor < batches.length) {
      const batch = batches[cursor]
      cursor += 1
      await runBatch(batch)
    }
  })
  await Promise.all(workers)

  return counts
}

// ---------------------------------------------------------------------------

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(request.url)

    const environmentIdParam = searchParams.get('environmentId')
    const instanceUrl = searchParams.get('instanceUrl')
    const refresh = searchParams.get('refresh') === 'true'

    const environmentId = environmentIdParam ? normalizeEnvironmentId(environmentIdParam) : null
    if (environmentIdParam && !ENVIRONMENT_ID_RE.test(environmentId ?? '')) {
      return NextResponse.json({ error: 'Invalid environmentId.' }, { status: 400 })
    }
    if (instanceUrl && !isValidDataverseUrl(instanceUrl)) {
      return NextResponse.json(
        { error: 'Invalid instanceUrl. Expected a canonical Dataverse URL.' },
        { status: 400 }
      )
    }
    if (!environmentId && !instanceUrl) {
      return NextResponse.json(
        { error: 'Provide environmentId, instanceUrl, or both.' },
        { status: 400 }
      )
    }

    // Every byte below is read with the caller's own delegated tokens, so the
    // cache entry must not be reachable by an admin whose token would have been
    // rejected upstream.
    const cacheKey = scopeCacheKey('pp:dataverse:table-storage', session, {
      environmentId,
      instanceUrl,
    })
    if (!refresh) {
      const cached = readCache(cacheKey)
      if (cached) return NextResponse.json(cached)
    }

    let degradedReason: string | undefined

    // ---- Source 1: Entitlement Insight API ---------------------------------
    if (environmentId) {
      try {
        const [database, file, log] = await Promise.all(
          CATEGORIES.map((category) => fetchEntitlementCategory(environmentId, category))
        )

        const keys = new Set<string>([...database.keys(), ...file.keys(), ...log.keys()])

        if (keys.size > 0) {
          // Metadata is a nicety here — a failure must not lose the megabytes.
          let metadata = new Map<string, TableMetadata>()
          if (instanceUrl) {
            try {
              const dataverseToken = await getDataverseTokenForUser(instanceUrl)
              if (dataverseToken) {
                metadata = await fetchEntityDefinitions(instanceUrl, dataverseToken)
              }
            } catch (metadataError) {
              logger.debug(
                '[Dataverse Table Storage] Could not enrich licensing rows with metadata:',
                metadataError instanceof Error ? metadataError.message : String(metadataError)
              )
            }
          }

          const tables: TableStorageRow[] = [...keys].map((key) => {
            const meta = metadata.get(key)
            const db = database.get(key) ?? 0
            const fl = file.get(key) ?? 0
            const lg = log.get(key) ?? 0
            return {
              name: meta?.logicalName ?? key,
              displayName: meta?.displayName ?? key,
              database: db,
              file: fl,
              log: lg,
              total: db + fl + lg,
              recordCount: null,
              isCustom: meta?.isCustom ?? null,
            }
          })

          tables.sort((a, b) => b.total - a.total)

          const body: TableStorageResponse = {
            source: 'licensing',
            unit: 'MB',
            tables,
            note: 'Per-table consumption from the Power Platform Licensing Entitlement Insight API — the same data the admin center shows. Snapshots refresh roughly every 24 hours.',
          }
          writeCache(cacheKey, body)
          return NextResponse.json(body)
        }

        degradedReason = 'The Entitlement Insight API returned no per-table rows for this environment.'
      } catch (licensingError) {
        const message =
          licensingError instanceof Error ? licensingError.message : String(licensingError)
        logger.debug('[Dataverse Table Storage] Licensing source unavailable:', message)
        degradedReason =
          'Per-table megabytes are unavailable — the Power Platform Licensing API did not return data for this tenant.'
      }
    }

    // ---- Source 2: Dataverse record counts -------------------------------
    if (!instanceUrl) {
      return NextResponse.json(
        {
          error:
            'Per-table storage is unavailable for this environment and no Dataverse instance URL was supplied for the record-count fallback.',
          degradedReason,
        },
        { status: 404 }
      )
    }

    const dataverseToken = await getDataverseTokenForUser(instanceUrl)
    if (!dataverseToken) {
      return NextResponse.json(
        { error: 'Failed to acquire a Dataverse token for this environment.', degradedReason },
        { status: 502 }
      )
    }

    const metadata = await fetchEntityDefinitions(instanceUrl, dataverseToken)
    const counts = await retrieveRecordCounts(instanceUrl, dataverseToken, [...metadata.keys()])

    const tables: TableStorageRow[] = [...counts.entries()]
      .map(([key, recordCount]) => {
        const meta = metadata.get(key)
        return {
          name: meta?.logicalName ?? key,
          displayName: meta?.displayName ?? key,
          database: 0,
          file: 0,
          log: 0,
          total: 0,
          recordCount,
          isCustom: meta?.isCustom ?? null,
        }
      })
      .filter((table) => (table.recordCount ?? 0) > 0)
      .sort((a, b) => (b.recordCount ?? 0) - (a.recordCount ?? 0))

    const body: TableStorageResponse = {
      source: 'recordCount',
      unit: 'records',
      tables,
      note: 'Ranked by row count from RetrieveTotalRecordCount, which reads a snapshot taken within the last 24 hours. Row count is a proxy for size, not the actual megabytes.',
      degradedReason,
    }
    writeCache(cacheKey, body)
    return NextResponse.json(body)
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to load Dataverse table storage',
      logPrefix: 'Dataverse Table Storage',
    })
  }
}
