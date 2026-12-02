import 'server-only'

import { randomUUID } from 'crypto'
import { constants, promises as fs } from 'fs'
import os from 'os'
import path from 'path'

import { FileStoreError, readJsonFile } from '@/lib/fileStore'
import { storageHistoryRoot } from '@/lib/power-platform/storageHistoryStore.server'
import { isCosmosConfigured, isCosmosRequired } from '@/lib/cosmosConfig'
import { isRedisConfigured, isRedisEnabledForRuntime, isRedisRequired } from '@/lib/redisConfig'
import { classifyBackendError, classifyLatency, worstStatus } from './classify'
import type { BackendDetail, BackendHealth, BackendId, StorageReason, StorageStatus } from './types'

/**
 * Bounded, read-only (or isolated-canary) probes for each persistence backend.
 *
 * Every probe returns a `BackendHealth` and never throws. A report contains only
 * a status and reason code from the closed vocabulary in `types.ts`, a latency
 * and a time: never a connection string, host name, key, token, tenant ID, file
 * path or upstream error text. Probes do not retry; the service layer caches
 * results so they cannot be used to hammer a backend.
 *
 * What each probe proves:
 * - Redis: connect, then write, read and delete one canary key named
 *   `p360:health:canary:<random>` with a 30 second expiry. The same write
 *   permission the session store needs.
 * - Cosmos DB: read-only. Reads the database and each container the portal
 *   uses (these need the `readMetadata` permission), then point-reads a canary
 *   item that does not exist (a data-plane read; a 404 is the healthy answer).
 *   Nothing is written, because the audit container also holds immutable audit
 *   records and a write costs request units. Whether the identity may WRITE is
 *   an operator acceptance step.
 * - Local files: write, read and delete one canary file in the directory, and
 *   check that each existing store file still parses. A directory that does not
 *   exist yet is not created.
 */

const CANARY_PREFIX = 'p360:health:canary:'
const CANARY_TTL_SECONDS = 30
const COSMOS_CANARY_ID = 'p360-health-canary'
const MAX_PARSE_BYTES = 16 * 1024 * 1024

const checkedAt = () => new Date().toISOString()

function health(
  id: BackendId,
  label: string,
  status: StorageStatus,
  reason: StorageReason,
  latencyMs: number | null,
  details?: BackendDetail[],
): BackendHealth {
  return { id, label, status, reason, latencyMs, checkedAt: checkedAt(), ...(details ? { details } : {}) }
}

// ── Redis ───────────────────────────────────────────────────────────────────

export interface RedisProbeClient {
  ping(): Promise<unknown>
  set(key: string, value: string, options: { expiration: { type: 'EX'; value: number } }): Promise<unknown>
  get(key: string): Promise<string | null>
  del(key: string): Promise<unknown>
}

export interface RedisProbeDeps {
  env?: NodeJS.ProcessEnv
  getClient?: () => Promise<RedisProbeClient | null>
  getLastFailure?: () => { status: StorageStatus; reason: StorageReason } | undefined
  hasBeenReady?: () => boolean
  now?: () => number
  newId?: () => string
}

function validRedisUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol
    return protocol === 'redis:' || protocol === 'rediss:'
  } catch {
    return false
  }
}

export async function probeRedis(deps: RedisProbeDeps = {}): Promise<BackendHealth> {
  const env = deps.env ?? process.env
  const now = deps.now ?? Date.now
  const make = (status: StorageStatus, reason: StorageReason, latency: number | null = null) =>
    health('redis', 'Redis', status, reason, latency)

  if (!isRedisConfigured(env)) {
    if (isRedisRequired(env)) return make('misconfigured', 'required_but_not_configured')
    if (env.AZURE_REDIS_HOST && env.AZURE_REDIS_USE_ENTRA_ID !== 'true') return make('misconfigured', 'entra_flag_missing')
    return make('not-configured', 'not_configured')
  }
  const entra = Boolean(env.AZURE_REDIS_HOST) && env.AZURE_REDIS_USE_ENTRA_ID === 'true'
  const connectionString = env.REDIS_URL || env.AZURE_REDIS_CONNECTION_STRING
  if (!entra && connectionString && !validRedisUrl(connectionString)) return make('misconfigured', 'invalid_url')
  if (!isRedisEnabledForRuntime(env)) return make('not-configured', 'disabled_in_development')

  const started = now()
  const key = `${CANARY_PREFIX}${(deps.newId ?? randomUUID)()}`
  let client: RedisProbeClient | null = null
  try {
    client = deps.getClient ? await deps.getClient() : await defaultRedisClient()
    if (!client) {
      const failure = (deps.getLastFailure ?? (await defaultLastFailure()))()
      const lost = (deps.hasBeenReady ?? (await defaultHasBeenReady()))()
      return make(failure?.status ?? 'unreachable', failure?.reason ?? (lost ? 'connection_lost' : 'connect_failed'))
    }

    const value = (deps.newId ?? randomUUID)()
    await client.ping()
    await client.set(key, value, { expiration: { type: 'EX', value: CANARY_TTL_SECONDS } })
    const readBack = await client.get(key)
    const latency = now() - started
    if (readBack !== value) return make('degraded', 'canary_failed', latency)
    const status = classifyLatency(latency)
    return make(status, status === 'ok' ? 'ok' : 'slow_response', latency)
  } catch (error) {
    const { status, reason } = classifyBackendError(error)
    return make(status, reason, now() - started)
  } finally {
    // Best effort: the canary also expires on its own.
    await client?.del(key).catch(() => undefined)
  }
}

async function defaultRedisClient(): Promise<RedisProbeClient | null> {
  const { getRedisClient } = await import('@/lib/redis/client')
  return (await getRedisClient()) as unknown as RedisProbeClient | null
}

async function defaultLastFailure() {
  const { getRedisLastFailure } = await import('@/lib/redis/client')
  return getRedisLastFailure
}

async function defaultHasBeenReady() {
  const { hasRedisBeenReady } = await import('@/lib/redis/client')
  return hasRedisBeenReady
}

// ── Cosmos DB ───────────────────────────────────────────────────────────────

/** The subset of the `@azure/cosmos` client the probe uses: read-only calls. */
export interface CosmosProbeClient {
  database(id: string): {
    read(): Promise<unknown>
    container(id: string): {
      read(): Promise<unknown>
      item(id: string, partitionKey: string): { read(): Promise<unknown> }
    }
  }
}

export interface CosmosProbeDeps {
  env?: NodeJS.ProcessEnv
  getClient?: () => CosmosProbeClient | Promise<CosmosProbeClient>
  getTargets?: () => { databaseId: string; containers: Record<string, string> }
  now?: () => number
}

function validCosmosEndpoint(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function statusCodeOf(value: unknown): number | undefined {
  const code = (value as { statusCode?: unknown } | null)?.statusCode
  return typeof code === 'number' ? code : undefined
}

async function probeCosmosContainer(
  database: ReturnType<CosmosProbeClient['database']>,
  name: string,
  containerId: string,
): Promise<BackendDetail> {
  const container = database.container(containerId)
  try {
    await container.read()
  } catch (error) {
    return { name, ...classifyBackendError(error, { notFound: 'container_not_found' }) }
  }
  try {
    const result = await container.item(COSMOS_CANARY_ID, COSMOS_CANARY_ID).read()
    const code = statusCodeOf(result)
    if (code !== undefined && code !== 404 && code >= 400) {
      const { status, reason } = classifyBackendError({ code })
      return { name, status, reason: reason === 'forbidden' ? 'data_read_denied' : reason }
    }
    return { name, status: 'ok', reason: 'ok' }
  } catch (error) {
    const { status, reason } = classifyBackendError(error)
    // A missing canary item is the expected answer to a read that proves access.
    if (status === 'misconfigured') return { name, status: 'ok', reason: 'ok' }
    return { name, status, reason: reason === 'forbidden' ? 'data_read_denied' : reason }
  }
}

export async function probeCosmos(deps: CosmosProbeDeps = {}): Promise<BackendHealth> {
  const env = deps.env ?? process.env
  const now = deps.now ?? Date.now
  const make = (status: StorageStatus, reason: StorageReason, latency: number | null = null, details?: BackendDetail[]) =>
    health('cosmos', 'Cosmos DB', status, reason, latency, details)

  if (!isCosmosConfigured(env)) {
    return isCosmosRequired(env)
      ? make('misconfigured', 'required_but_not_configured')
      : make('not-configured', 'not_configured')
  }
  if (!validCosmosEndpoint(env.COSMOS_DB_ENDPOINT as string)) return make('misconfigured', 'invalid_endpoint')

  const started = now()
  try {
    const client = deps.getClient ? await deps.getClient() : await defaultCosmosClient()
    const targets = deps.getTargets ? deps.getTargets() : (await import('@/lib/cosmos/cosmosClient')).getCosmosProbeTargets()
    const database = client.database(targets.databaseId)

    try {
      await database.read()
    } catch (error) {
      const { status, reason } = classifyBackendError(error, { notFound: 'database_not_found' })
      return make(status, reason, now() - started, [{ name: 'database', status, reason }])
    }

    const containers = await Promise.all(
      Object.entries(targets.containers).map(([name, id]) => probeCosmosContainer(database, name, id)),
    )
    const details: BackendDetail[] = [{ name: 'database', status: 'ok', reason: 'ok' }, ...containers]
    const latency = now() - started
    const worst = worstStatus(details.map(detail => detail.status))
    if (worst !== 'ok') {
      const first = details.find(detail => detail.status === worst) as BackendDetail
      return make(worst, first.reason, latency, details)
    }
    const status = classifyLatency(latency)
    return make(status, status === 'ok' ? 'ok' : 'slow_response', latency, details)
  } catch (error) {
    const { status, reason } = classifyBackendError(error)
    return make(status, reason, now() - started)
  }
}

async function defaultCosmosClient(): Promise<CosmosProbeClient> {
  const { getCosmosClient } = await import('@/lib/cosmos/cosmosClient')
  return getCosmosClient() as unknown as CosmosProbeClient
}

// ── Local files ─────────────────────────────────────────────────────────────

interface DirectoryProbeInput {
  id: BackendId
  label: string
  dir: string
  /** The host may clear this location on restart or redeploy. */
  ephemeral: boolean
  files: Array<{ name: string; file: string }>
  now: () => number
}

async function nearestExistingAncestor(dir: string): Promise<string> {
  let current = dir
  for (;;) {
    try {
      await fs.stat(current)
      return current
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      current = parent
    }
  }
}

async function proveWritable(dir: string): Promise<void> {
  let stat
  try {
    stat = await fs.stat(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // Not created yet: the store creates it on first write. Check that it could be.
    const ancestor = await nearestExistingAncestor(dir)
    if (!(await fs.stat(ancestor)).isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' })
    await fs.access(ancestor, constants.W_OK)
    return
  }
  if (!stat.isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' })

  const canary = path.join(dir, `.p360-health-${randomUUID()}.tmp`)
  const token = randomUUID()
  try {
    await fs.writeFile(canary, token, 'utf-8')
    if ((await fs.readFile(canary, 'utf-8')) !== token) throw Object.assign(new Error('canary mismatch'), { code: 'ECANARY' })
  } finally {
    await fs.rm(canary, { force: true }).catch(() => undefined)
  }
}

async function probeStoreFile(name: string, file: string): Promise<BackendDetail> {
  try {
    const stat = await fs.stat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw new FileStoreError('store_file_unreadable')
    })
    if (stat && stat.size <= MAX_PARSE_BYTES) await readJsonFile(file)
    return { name, status: 'ok', reason: 'ok' }
  } catch (error) {
    if (error instanceof FileStoreError) return { name, status: 'degraded', reason: error.reason }
    return { name, status: 'degraded', reason: 'store_file_unreadable' }
  }
}

async function probeDirectory(input: DirectoryProbeInput): Promise<BackendHealth> {
  const started = input.now()
  try {
    await proveWritable(input.dir)
  } catch (error) {
    const { status, reason } = classifyBackendError(error, { target: 'file' })
    const failure = (error as NodeJS.ErrnoException).code === 'ECANARY' ? ('canary_failed' as const) : reason
    return health(input.id, input.label, status, failure, input.now() - started)
  }

  const details = await Promise.all(input.files.map(entry => probeStoreFile(entry.name, entry.file)))
  const latency = input.now() - started
  const worst = worstStatus(details.map(detail => detail.status))
  if (worst !== 'ok') {
    const first = details.find(detail => detail.status === worst) as BackendDetail
    return health(input.id, input.label, worst, first.reason, latency, details)
  }
  if (input.ephemeral) return health(input.id, input.label, 'degraded', 'ephemeral_location', latency, details)
  return health(input.id, input.label, 'ok', 'ok', latency, details)
}

export const APP_DATA_FILES = [
  { name: 'tenant-registry', file: 'tenant-registry.json' },
  { name: 'tenant-rbac', file: 'tenant-rbac.json' },
  { name: 'alert-settings', file: 'power-platform-alerts.json' },
  { name: 'drift-baselines', file: 'power-platform-drift.json' },
  { name: 'payg-guardrails', file: 'power-platform-payg-guardrails.json' },
] as const

export interface FileProbeDeps {
  dir?: string
  ephemeral?: boolean
  now?: () => number
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/** `App_Data` under the working directory: tenant registry, role overrides and the Cosmos-less fallbacks. */
export function probeAppData(deps: FileProbeDeps = {}): Promise<BackendHealth> {
  const dir = deps.dir ?? path.join(process.cwd(), 'App_Data')
  const ephemeral = deps.ephemeral ?? (deps.dir === undefined && isInside(os.tmpdir(), dir))
  return probeDirectory({
    id: 'app-data',
    label: 'Local data files',
    dir,
    ephemeral,
    files: APP_DATA_FILES.map(entry => ({ name: entry.name, file: path.join(dir, entry.file) })),
    now: deps.now ?? Date.now,
  })
}

/** The per-tenant environment storage trend directory. */
export function probeStorageHistory(deps: FileProbeDeps = {}): Promise<BackendHealth> {
  const root = deps.dir === undefined ? storageHistoryRoot() : { dir: deps.dir, ephemeral: deps.ephemeral ?? false }
  return probeDirectory({
    id: 'storage-history',
    label: 'Storage history files',
    dir: root.dir,
    ephemeral: deps.ephemeral ?? root.ephemeral,
    files: [],
    now: deps.now ?? Date.now,
  })
}
