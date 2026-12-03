/**
 * Per-tenant portal RBAC.
 *
 * Layers on top of the env-driven `resolveRoleForEmail()` in `src/lib/rbac.ts`.
 * A user's effective role in a given tenant is resolved as:
 *
 *   1. explicit per-tenant override (App_Data/tenant-rbac.json)
 *   2. env-var role from `resolveRoleForEmail()` (applies to all tenants)
 *   3. RBAC_DEFAULT_ROLE (`viewer` if unset)
 *
 * Mutations append to App_Data/tenant-rbac-audit.jsonl (append-only). The entry
 * is written before the change and a failed write refuses the change (see
 * `TenantRoleAuditError`).
 */

import 'server-only'
import { promises as fs } from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import type { Session } from 'next-auth'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getRoleFromSession, hasPermission, resolveRoleForEmail, type Permission, type PortalRole } from '@/lib/rbac'

const STORE_DIR = path.join(process.cwd(), 'App_Data')
const STORE_PATH = path.join(STORE_DIR, 'tenant-rbac.json')
const AUDIT_PATH = path.join(STORE_DIR, 'tenant-rbac-audit.jsonl')

interface RbacFile {
  version: 1
  /** email (lowercased) → { tenantId → PortalRole } */
  assignments: Record<string, Record<string, PortalRole>>
}

const RbacFileSchema = z.object({
  assignments: z.record(z.string(), z.record(z.string(), z.enum(['admin', 'operator', 'viewer']))),
})

let memCache: { data: RbacFile; expiresAt: number } | null = null
const MEM_CACHE_TTL_MS = 60_000
let writeLock: Promise<void> = Promise.resolve()

function emptyFile(): RbacFile {
  return { version: 1, assignments: {} }
}

async function readFromDisk(): Promise<RbacFile> {
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf-8')
    const parsed = RbacFileSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) throw new Error('Invalid tenant role configuration')
    return { version: 1, assignments: parsed.data.assignments }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return emptyFile()
    }
    throw error
  }
}

async function writeToDisk(data: RbacFile): Promise<void> {
  await fs.mkdir(STORE_DIR, { recursive: true })
  const tmp = `${STORE_PATH}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
  await fs.rename(tmp, STORE_PATH)
}

async function getFile(): Promise<RbacFile> {
  if (memCache && memCache.expiresAt > Date.now()) return memCache.data
  const data = await readFromDisk()
  memCache = { data, expiresAt: Date.now() + MEM_CACHE_TTL_MS }
  return data
}

function invalidateCache() {
  memCache = null
}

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

/**
 * Raised, before any role is changed, when the role-change log cannot be
 * written. Role overrides decide who may do what, so a change with no record is
 * refused rather than applied. Safe to show to the caller: it carries no path,
 * tenant, user or upstream detail.
 */
export class TenantRoleAuditError extends Error {
  readonly code = 'audit_unavailable'
  readonly changeApplied = false

  constructor() {
    super('The role change was not applied because its audit record could not be saved. Check storage health, then try again.')
    this.name = 'TenantRoleAuditError'
  }
}

let auditFailureLogged = false

async function appendAudit(entry: Record<string, unknown>): Promise<void> {
  try {
    await fs.mkdir(STORE_DIR, { recursive: true })
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'
    await fs.appendFile(AUDIT_PATH, line, 'utf-8')
    auditFailureLogged = false
  } catch (err) {
    // Log the failure class once until a write succeeds again. Never the error
    // object, path, user or tenant: they can carry identifiers.
    if (!auditFailureLogged) {
      auditFailureLogged = true
      const code = err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? err.code : 'unknown'
      console.error(`[tenant-rbac] Role changes are refused: the role-change log cannot be written (${code}).`)
    }
    throw new TenantRoleAuditError()
  }
}

/**
 * The audit entry is written first so that any change that takes effect has a
 * record. If the change itself then fails, a follow-up entry says so; that entry
 * is best effort because the change did not happen.
 */
async function auditThenApply(
  entry: { action: 'grant' | 'revoke' } & Record<string, unknown>,
  apply: () => Promise<void>,
): Promise<void> {
  await appendAudit(entry)
  try {
    await apply()
  } catch (error) {
    await appendAudit({ ...entry, action: `${entry.action}_failed` }).catch(() => undefined)
    throw error
  }
}

/** Resolve the effective portal role for the given user in the given tenant. */
export async function resolveRoleForUserInTenant(
  email: string | null | undefined,
  tenantId: string,
  fallbackRole: PortalRole = resolveRoleForEmail(email),
): Promise<PortalRole> {
  if (!email) return fallbackRole
  const file = await getFile()
  const override = file.assignments[email.toLowerCase()]?.[tenantId]
  if (override === 'admin' || override === 'operator' || override === 'viewer') {
    return override
  }
  return fallbackRole
}

/** List every tenant in which the user has an explicit per-tenant override. */
export async function listTenantsWithOverrideForUser(
  email: string | null | undefined
): Promise<Array<{ tenantId: string; role: PortalRole }>> {
  if (!email) return []
  const file = await getFile()
  const overrides = file.assignments[email.toLowerCase()] ?? {}
  return Object.entries(overrides).map(([tenantId, role]) => ({ tenantId, role }))
}

/** List every override for a given tenant (one row per user). */
export async function listOverridesForTenant(
  tenantId: string
): Promise<Array<{ email: string; role: PortalRole }>> {
  const file = await getFile()
  const out: Array<{ email: string; role: PortalRole }> = []
  for (const [email, byTenant] of Object.entries(file.assignments)) {
    const role = byTenant?.[tenantId]
    if (role) out.push({ email, role })
  }
  return out
}

/** List all overrides across all tenants and users (for the admin matrix). */
export async function listAllOverrides(): Promise<
  Array<{ email: string; tenantId: string; role: PortalRole }>
> {
  const file = await getFile()
  const out: Array<{ email: string; tenantId: string; role: PortalRole }> = []
  for (const [email, byTenant] of Object.entries(file.assignments)) {
    for (const [tenantId, role] of Object.entries(byTenant ?? {})) {
      out.push({ email, tenantId, role })
    }
  }
  return out
}

export async function grantRole(input: {
  email: string
  tenantId: string
  role: PortalRole
  actorEmail?: string | null
}): Promise<void> {
  const email = input.email.toLowerCase()
  await withLock(async () => {
    const file = await readFromDisk()
    const prev = file.assignments[email]?.[input.tenantId]
    if (!file.assignments[email]) file.assignments[email] = {}
    file.assignments[email][input.tenantId] = input.role
    await auditThenApply(
      {
        action: 'grant',
        actor: input.actorEmail ?? null,
        target: email,
        tenantId: input.tenantId,
        from: prev ?? null,
        to: input.role,
      },
      async () => {
        await writeToDisk(file)
        invalidateCache()
      },
    )
  })
}

export async function revokeRole(input: {
  email: string
  tenantId: string
  actorEmail?: string | null
}): Promise<void> {
  const email = input.email.toLowerCase()
  await withLock(async () => {
    const file = await readFromDisk()
    const byTenant = file.assignments[email]
    if (!byTenant || !byTenant[input.tenantId]) return
    const prev = byTenant[input.tenantId]
    delete byTenant[input.tenantId]
    if (Object.keys(byTenant).length === 0) {
      delete file.assignments[email]
    }
    await auditThenApply(
      {
        action: 'revoke',
        actor: input.actorEmail ?? null,
        target: email,
        tenantId: input.tenantId,
        from: prev,
        to: null,
      },
      async () => {
        await writeToDisk(file)
        invalidateCache()
      },
    )
  })
}

/** Test-only: clear the in-process cache. */
export function _clearCache(): void {
  invalidateCache()
}

/**
 * Verify the session has a given permission *within a specific tenant*.
 * Returns a 403 NextResponse if denied, otherwise null.
 *
 * Use in API routes alongside `verifyAuth()`:
 *
 *   const session = await verifyAuth()
 *   if (!session) return UNAUTHORIZED_RESPONSE()
 *   const denied = await requireTenantPermission(session, tenantId, 'rbac.manage')
 *   if (denied) return denied
 */
export async function requireTenantPermission(
  session: Session,
  tenantId: string,
  permission: Permission
): Promise<NextResponse | null> {
  const email = session.user?.email
  const fallback = session.user?.tenantId?.toLowerCase() === tenantId.toLowerCase()
    ? getRoleFromSession(session) : resolveRoleForEmail(email)
  const role = await resolveRoleForUserInTenant(email, tenantId, fallback)
  if (!hasPermission(role, permission)) {
    return NextResponse.json(
      {
        error: 'Forbidden',
        message: `Insufficient permissions in tenant ${tenantId}`,
      },
      { status: 403 }
    )
  }
  return null
}

/** Same as `requireTenantPermission` but returns boolean (for UI gating). */
export async function hasTenantPermission(
  session: Session,
  tenantId: string,
  permission: Permission
): Promise<boolean> {
  const role = await resolveRoleForUserInTenant(session.user?.email, tenantId)
  return hasPermission(role, permission)
}
