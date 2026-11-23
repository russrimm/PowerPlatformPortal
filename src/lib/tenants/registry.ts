/**
 * Tenant registry — file-backed list of tenants the portal can manage.
 *
 * Storage: <repo>/App_Data/tenant-registry.json
 *
 * Single-instance write semantics (matches existing kpi-snapshots / cve-pulse
 * snapshot stores). Writes are atomic via tmp + rename. Reads + writes serialize
 * through an in-process mutex so concurrent requests on the same node cannot
 * interleave a partial update.
 *
 * A 60-second in-memory cache fronts disk reads. Cross-process invalidation is
 * not implemented because portal deployments are typically single-instance and
 * the registry mutation rate is low; a restart picks up any external edits.
 */

import 'server-only'
import { promises as fs } from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { z } from 'zod'
import type { RegisteredTenant, TenantHealth } from './types'
import { AddTenantSchema, type AddTenantInput } from '@/lib/schemas/multi-tenant'
import { getAccountTenantId } from '@/lib/accountTenant'

const STORE_DIR = path.join(process.cwd(), 'App_Data')
const STORE_PATH = path.join(STORE_DIR, 'tenant-registry.json')
const MEM_CACHE_TTL_MS = 60_000

interface RegistryFile {
  version: 1
  tenants: RegisteredTenant[]
}

const RegistryFileSchema = z.object({
  version: z.literal(1),
  tenants: z.array(AddTenantSchema.safeExtend({
    isHome: z.boolean().optional(),
    addedBy: z.string().optional(),
    addedAt: z.string().optional(),
    lastHealth: z.object({
      status: z.enum(['healthy', 'slow', 'degraded', 'unauthorized', 'unknown']),
      latencyMs: z.number().finite().nonnegative().optional(),
      checkedAt: z.string().optional(),
      message: z.string().optional(),
    }).optional(),
  })),
})

interface MemCache {
  data: RegistryFile
  expiresAt: number
}

let memCache: MemCache | null = null
let writeLock: Promise<void> = Promise.resolve()

function emptyFile(): RegistryFile {
  return { version: 1, tenants: [] }
}

async function readFromDisk(): Promise<RegistryFile> {
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf-8')
    const parsed = RegistryFileSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) throw new Error('Invalid tenant registry configuration')
    return parsed.data
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return emptyFile()
    }
    throw error
  }
}

async function writeToDisk(data: RegistryFile): Promise<void> {
  await fs.mkdir(STORE_DIR, { recursive: true })
  const tmp = `${STORE_PATH}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
  await fs.rename(tmp, STORE_PATH)
}

async function getRegistry(): Promise<RegistryFile> {
  if (memCache && memCache.expiresAt > Date.now()) {
    return memCache.data
  }
  const data = await readFromDisk()
  memCache = { data, expiresAt: Date.now() + MEM_CACHE_TTL_MS }
  return data
}

function invalidateCache() {
  memCache = null
}

/** Serialize a mutation behind the in-process write lock. */
async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock
  let release: () => void = () => {}
  writeLock = new Promise<void>((resolve) => {
    release = resolve
  })
  try {
    await prev
    return await fn()
  } finally {
    release()
  }
}

export function getHomeTenantId(): string | null {
  return (
    process.env.HOME_TENANT_ID ||
    process.env.AUTH_AZURE_AD_TENANT_ID ||
    process.env.AZURE_TENANT_ID ||
    null
  )
}

async function homeTenantFromEnv(): Promise<RegisteredTenant | null> {
  const account = await getAccountTenantId()
  const id = account ?? getHomeTenantId()
  if (!id) return null
  return {
    tenantId: id,
    displayName: account ? 'Signed-in organization' : process.env.HOME_TENANT_DISPLAY_NAME || 'Home tenant',
    domain: account ? undefined : process.env.HOME_TENANT_DOMAIN,
    authMode: 'delegated',
    isHome: true,
  }
}

/**
 * List all tenants known to the portal. The verified account's home tenant is
 * present and merged with any tenants in the registry file. Secondary tenants
 * are filtered to exclude any whose `tenantId` collides with the home tenant.
 */
export async function listTenants(): Promise<RegisteredTenant[]> {
  const file = await getRegistry()
  const home = await homeTenantFromEnv()
  const secondaries = file.tenants.filter((t) => !home || t.tenantId !== home.tenantId)
  return home ? [{ ...home }, ...secondaries] : secondaries
}

export async function getTenant(tenantId: string): Promise<RegisteredTenant | null> {
  const list = await listTenants()
  return list.find((t) => t.tenantId.toLowerCase() === tenantId.toLowerCase()) ?? null
}

export async function addTenant(input: AddTenantInput & {
  addedBy?: string
}): Promise<RegisteredTenant> {
  const home = await homeTenantFromEnv()
  if (home && home.tenantId === input.tenantId) {
    throw new Error('Cannot register the home tenant as a secondary tenant')
  }

  return withLock(async () => {
    const file = await readFromDisk()
    if (file.tenants.some((t) => t.tenantId === input.tenantId)) {
      throw new Error(`Tenant ${input.tenantId} is already registered`)
    }
    const next: RegisteredTenant = {
      tenantId: input.tenantId,
      displayName: input.displayName,
      domain: input.domain,
      authMode: input.authMode,
      appOnlyClientId: input.appOnlyClientId,
      appOnlySecretRef: input.appOnlySecretRef,
      addedBy: input.addedBy,
      addedAt: new Date().toISOString(),
      lastHealth: { status: 'unknown' },
    }
    file.tenants.push(next)
    await writeToDisk(file)
    invalidateCache()
    return next
  })
}

export async function removeTenant(tenantId: string): Promise<void> {
  const home = await homeTenantFromEnv()
  if (home && home.tenantId === tenantId) {
    throw new Error('Cannot remove the home tenant')
  }
  await withLock(async () => {
    const file = await readFromDisk()
    const before = file.tenants.length
    file.tenants = file.tenants.filter((t) => t.tenantId !== tenantId)
    if (file.tenants.length === before) return
    await writeToDisk(file)
    invalidateCache()
  })
}

export async function updateTenantHealth(tenantId: string, health: TenantHealth): Promise<void> {
  const home = await homeTenantFromEnv()
  if (home && home.tenantId === tenantId) {
    // Home tenant is env-derived; skip persistence and rely on cache below.
    return
  }
  await withLock(async () => {
    const file = await readFromDisk()
    const t = file.tenants.find((x) => x.tenantId === tenantId)
    if (!t) return
    t.lastHealth = { ...health, checkedAt: health.checkedAt ?? new Date().toISOString() }
    await writeToDisk(file)
    invalidateCache()
  })
}

/** Test-only: clear the in-process cache. */
export function _clearCache(): void {
  invalidateCache()
}
