/**
 * Per-tenant portal RBAC.
 *
 * Layers on top of the env-driven bootstrap lists in `src/lib/rbac.ts`.
 * A user's effective role in a given tenant is resolved by
 * `resolveTenantAccess()` from the VERIFIED (tenant, object ID) pair in the
 * session, never from an email alone:
 *
 *   1. explicit per-tenant override (App_Data/tenant-rbac.json) whose email
 *      lookup key matches AND whose identity binding matches the session
 *   2. identity from the target tenant itself: the role its own token earned
 *   3. identity from the operator tenant (HOME_TENANT_ID): the bootstrap lists,
 *      else RBAC_DEFAULT_ROLE (`viewer` if unset)
 *   4. anyone else is not admitted to the tenant (no role at all)
 *
 * An override is stored under an email lookup key. It carries an optional
 * binding `{ tenantId, objectId }`:
 *   - bound (explicit grant, or bound on first use): honored only for exactly
 *     that tenant and object ID, so a changed or re-used email cannot inherit it
 *   - unbound (assignments written before binding existed): honored only for an
 *     identity from the target tenant or the operator tenant, and bound to that
 *     identity on first use (trust on first use)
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
import {
  getRoleFromSession, hasPermission, resolveEnvRoleForIdentity, type Permission, type PortalRole,
} from '@/lib/rbac'
import { getOperatorTenantId, normalizeEmail, normalizeGuid } from '@/lib/identity'
import { getTenant } from '@/lib/tenants/registry'

const STORE_DIR = path.join(process.cwd(), 'App_Data')
const STORE_PATH = path.join(STORE_DIR, 'tenant-rbac.json')
const AUDIT_PATH = path.join(STORE_DIR, 'tenant-rbac-audit.jsonl')

interface IdentityBinding {
  /** Verified `tid` of the identity the assignment belongs to. */
  tenantId: string
  /** Verified `oid` of that identity. */
  objectId: string
}

interface RbacFile {
  version: 1
  /** email (lowercased) → { tenantId → PortalRole } */
  assignments: Record<string, Record<string, PortalRole>>
  /** email (lowercased) → { tenantId → identity the assignment is bound to } */
  bindings: Record<string, Record<string, IdentityBinding>>
}

const RbacFileSchema = z.object({
  assignments: z.record(z.string(), z.record(z.string(), z.enum(['admin', 'operator', 'viewer']))),
  bindings: z.record(z.string(), z.record(z.string(), z.object({
    tenantId: z.string().refine(value => normalizeGuid(value) !== null),
    objectId: z.string().refine(value => normalizeGuid(value) !== null),
  }))).optional(),
})

let memCache: { data: RbacFile; expiresAt: number } | null = null
const MEM_CACHE_TTL_MS = 60_000
let writeLock: Promise<void> = Promise.resolve()

function emptyFile(): RbacFile {
  return { version: 1, assignments: {}, bindings: {} }
}

async function readFromDisk(): Promise<RbacFile> {
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf-8')
    const parsed = RbacFileSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) throw new Error('Invalid tenant role configuration')
    return { version: 1, assignments: parsed.data.assignments, bindings: parsed.data.bindings ?? {} }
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
  entry: { action: 'grant' | 'revoke' | 'bind' } & Record<string, unknown>,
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

function ciGet<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  if (!record) return undefined
  const wanted = key.toLowerCase()
  for (const [candidate, value] of Object.entries(record)) {
    if (candidate.toLowerCase() === wanted) return value
  }
  return undefined
}

function ciDelete<T>(record: Record<string, T>, key: string): void {
  const wanted = key.toLowerCase()
  for (const candidate of Object.keys(record)) {
    if (candidate.toLowerCase() === wanted) delete record[candidate]
  }
}

interface SessionIdentity {
  tenantId: string
  objectId: string
  email: string | null
  rawEmail: string | null
  emailTrusted: boolean
}

/** Verified identity from the session. Null (fail closed) unless both tenant and object ID are present. */
function identityFromSession(session: Session | null | undefined): SessionIdentity | null {
  const user = session?.user
  const tenantId = normalizeGuid(user?.tenantId)
  const objectId = normalizeGuid(user?.objectId)
  if (!user || !tenantId || !objectId) return null
  const emailTrusted = user.emailTrusted !== false
  return {
    tenantId,
    objectId,
    email: emailTrusted ? normalizeEmail(user.email) : null,
    rawEmail: user.email ?? null,
    emailTrusted,
  }
}

/**
 * Bind an unbound assignment to the first valid identity that uses it. False when
 * another identity won the race. Like every role change, the binding is audited
 * first; if the log cannot be written the binding is not stored, and the
 * assignment keeps working unbound for the identities already allowed to use it.
 */
async function bindOnFirstUse(email: string, tenantId: string, identity: SessionIdentity): Promise<boolean> {
  try {
    return await withLock(async () => {
      const file = await readFromDisk()
      const existing = ciGet(file.bindings[email], tenantId)
      if (existing) return existing.tenantId === identity.tenantId && existing.objectId === identity.objectId
      if (!ciGet(file.assignments[email], tenantId)) return false
      file.bindings[email] = { ...file.bindings[email], [tenantId]: { tenantId: identity.tenantId, objectId: identity.objectId } }
      await auditThenApply(
        { action: 'bind', actor: null, target: email, tenantId, from: null, to: null },
        async () => {
          await writeToDisk(file)
          invalidateCache()
        },
      )
      return true
    })
  } catch (error) {
    if (!(error instanceof TenantRoleAuditError)) {
      console.error('[tenant-rbac] Could not record the identity binding for a role assignment.')
    }
    // The tenant check above already limited who reaches this point; keep the owner working.
    return true
  }
}

async function findOverride(identity: SessionIdentity, tenantId: string): Promise<PortalRole | undefined> {
  if (!identity.email) return undefined
  const file = await getFile()
  const role = ciGet(file.assignments[identity.email], tenantId)
  if (!role) return undefined
  const binding = ciGet(file.bindings[identity.email], tenantId)
  if (binding) {
    return binding.tenantId.toLowerCase() === identity.tenantId && binding.objectId.toLowerCase() === identity.objectId
      ? role : undefined
  }
  if (identity.tenantId !== tenantId && identity.tenantId !== getOperatorTenantId()) return undefined
  return await bindOnFirstUse(identity.email, tenantId, identity) ? role : undefined
}

export interface TenantAccess {
  /** Effective role, or null when the identity is not admitted to the tenant at all. */
  role: PortalRole | null
  /** True when an explicit per-tenant assignment decided the role. */
  explicit: boolean
}

/**
 * Effective access of the signed-in identity in `tenantId`. The caller is
 * responsible for checking that the tenant is registered.
 */
export async function resolveTenantAccess(
  session: Session | null | undefined,
  tenantId: string,
): Promise<TenantAccess> {
  const identity = identityFromSession(session)
  const target = normalizeGuid(tenantId)
  if (!session || !identity || !target) return { role: null, explicit: false }

  const override = await findOverride(identity, target)
  if (override) return { role: override, explicit: true }

  if (identity.tenantId === target) return { role: getRoleFromSession(session), explicit: false }
  if (identity.tenantId === getOperatorTenantId()) {
    return {
      role: resolveEnvRoleForIdentity({
        email: identity.rawEmail, tenantId: identity.tenantId, objectId: identity.objectId, emailTrusted: identity.emailTrusted,
      }),
      explicit: false,
    }
  }
  return { role: null, explicit: false }
}

/** Effective role in `tenantId`, or null when the identity is not admitted. */
export async function resolveRoleForSession(
  session: Session | null | undefined,
  tenantId: string,
): Promise<PortalRole | null> {
  return (await resolveTenantAccess(session, tenantId)).role
}

/** The session's verified tenant is the operator tenant (HOME_TENANT_ID). */
export function isOperatorTenantSession(session: Session | null | undefined): boolean {
  const operator = getOperatorTenantId()
  const tenantId = normalizeGuid(session?.user?.tenantId)
  return !!operator && !!tenantId && tenantId === operator
}

/**
 * Gate for portal-wide changes (tenant registry, role management across tenants):
 * only identities issued by the operator tenant may make them. In a deployment
 * that admits any organization (`organizations` authority), a role earned from
 * another tenant's own claims governs that tenant's context only.
 */
export function requireOperatorTenant(session: Session | null | undefined): NextResponse | null {
  if (isOperatorTenantSession(session)) return null
  return NextResponse.json(
    {
      error: 'Forbidden',
      message: 'This action requires an identity from the operator tenant (HOME_TENANT_ID).',
    },
    { status: 403 },
  )
}

/** List every override for a given tenant (one row per user). */
export async function listOverridesForTenant(
  tenantId: string
): Promise<Array<{ email: string; role: PortalRole; bound: boolean }>> {
  const file = await getFile()
  const out: Array<{ email: string; role: PortalRole; bound: boolean }> = []
  for (const [email, byTenant] of Object.entries(file.assignments)) {
    const role = ciGet(byTenant, tenantId)
    if (role) out.push({ email, role, bound: !!ciGet(file.bindings[email], tenantId) })
  }
  return out
}

/** List all overrides across all tenants and users (for the admin matrix). */
export async function listAllOverrides(): Promise<
  Array<{ email: string; tenantId: string; role: PortalRole; bound: boolean }>
> {
  const file = await getFile()
  const out: Array<{ email: string; tenantId: string; role: PortalRole; bound: boolean }> = []
  for (const [email, byTenant] of Object.entries(file.assignments)) {
    for (const [tenantId, role] of Object.entries(byTenant ?? {})) {
      out.push({ email, tenantId, role, bound: !!ciGet(file.bindings[email], tenantId) })
    }
  }
  return out
}

/**
 * Grant a per-tenant role to an email lookup key. Pass `identityTenantId` and
 * `objectId` together to bind the assignment to one verified identity; this is
 * required to admit someone from a tenant other than the target or operator
 * tenant, and is the strongest form for everyone else.
 */
export async function grantRole(input: {
  email: string
  tenantId: string
  role: PortalRole
  actorEmail?: string | null
  identityTenantId?: string | null
  objectId?: string | null
}): Promise<void> {
  const email = normalizeEmail(input.email)
  if (!email) throw new Error('A valid ASCII email address is required')
  const tenantId = input.tenantId.toLowerCase()
  const identityTenantId = input.identityTenantId ? normalizeGuid(input.identityTenantId) : null
  const objectId = input.objectId ? normalizeGuid(input.objectId) : null
  if (!!input.identityTenantId !== !!input.objectId || (input.identityTenantId && !identityTenantId) || (input.objectId && !objectId)) {
    throw new Error('identityTenantId and objectId must both be valid GUIDs when either is given')
  }
  await withLock(async () => {
    const file = await readFromDisk()
    const prev = ciGet(file.assignments[email], tenantId)
    file.assignments[email] = { ...file.assignments[email] }
    ciDelete(file.assignments[email], tenantId)
    file.assignments[email][tenantId] = input.role
    // A new grant replaces any earlier identity binding; it is re-bound on first use unless given.
    if (file.bindings[email]) ciDelete(file.bindings[email], tenantId)
    if (identityTenantId && objectId) {
      file.bindings[email] = { ...file.bindings[email], [tenantId]: { tenantId: identityTenantId, objectId } }
    }
    await auditThenApply(
      {
        action: 'grant',
        actor: input.actorEmail ?? null,
        target: email,
        tenantId,
        from: prev ?? null,
        to: input.role,
        bound: !!(identityTenantId && objectId),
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
  const email = normalizeEmail(input.email)
  if (!email) throw new Error('A valid ASCII email address is required')
  await withLock(async () => {
    const file = await readFromDisk()
    const byTenant = file.assignments[email]
    const prev = ciGet(byTenant, input.tenantId)
    if (!byTenant || !prev) return
    ciDelete(byTenant, input.tenantId)
    if (Object.keys(byTenant).length === 0) {
      delete file.assignments[email]
    }
    if (file.bindings[email]) {
      ciDelete(file.bindings[email], input.tenantId)
      if (Object.keys(file.bindings[email]).length === 0) delete file.bindings[email]
    }
    await auditThenApply(
      {
        action: 'revoke',
        actor: input.actorEmail ?? null,
        target: email,
        tenantId: input.tenantId.toLowerCase(),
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
 * Returns a 403 NextResponse if denied, otherwise null. The tenant must be
 * registered (or be the signed-in account's own organization) and the identity
 * must be admitted to it; an unknown tenant is denied for every role.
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
  if (await hasTenantPermission(session, tenantId, permission)) return null
  return NextResponse.json(
    {
      error: 'Forbidden',
      message: `Insufficient permissions in tenant ${tenantId}`,
    },
    { status: 403 }
  )
}

/** Same as `requireTenantPermission` but returns boolean (for UI gating). */
export async function hasTenantPermission(
  session: Session,
  tenantId: string,
  permission: Permission
): Promise<boolean> {
  const tenant = await getTenant(tenantId)
  if (!tenant) return false
  const role = await resolveRoleForSession(session, tenant.tenantId)
  return role !== null && hasPermission(role, permission)
}
