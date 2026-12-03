import 'server-only'

import { verifySession } from '@/lib/dal/session'
import { getRequestedTenantId } from '@/lib/dal/tenant-context'
import { getTenant } from '@/lib/tenants/registry'
import { hasPermission, type Permission } from '@/lib/rbac'
import { resolveRoleForSession } from '@/lib/rbac/tenant-rbac'
import { normalizeGuid } from '@/lib/identity'
import { GUID_RE } from '@/lib/validators'

const authorizedTenantBrand = Symbol('authorizedTenant')

export interface AuthorizedTenantContext {
  readonly tenantId: string
  readonly userId: string
  readonly [authorizedTenantBrand]: true
}

// Object identity, not caller-supplied fields, establishes provenance.
const contexts = new WeakMap<AuthorizedTenantContext, Permission>()

export class TenantAccessError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Set only when the caller's own role lacks this permission, never for an unknown or unregistered tenant. */
    readonly requiredPermission?: Permission,
  ) {
    super(message)
    this.name = 'TenantAccessError'
  }
}

export async function resolveRegisteredTenantId(requested?: string | null): Promise<string> {
  const selected = await getRequestedTenantId(requested)
  if (typeof selected !== 'string' || !GUID_RE.test(selected)) {
    throw new TenantAccessError('Invalid or unavailable tenant', 403)
  }
  const tenant = await getTenant(selected.toLowerCase())
  if (!tenant) throw new TenantAccessError('Invalid or unavailable tenant', 403)
  return tenant.tenantId
}

/** Authenticate first, then authorize the selected tenant rather than the global role. */
export async function authorizeTenant(
  permission: Permission,
  requested?: string | null,
): Promise<AuthorizedTenantContext> {
  const session = await verifySession()
  if (!session?.user?.email || !hasVerifiedIdentity(session)) throw new TenantAccessError('Unauthorized', 401)

  const tenantId = await resolveRegisteredTenantId(requested)
  const role = await resolveRoleForSession(session, tenantId)
  if (role === null) throw new TenantAccessError('Forbidden', 403)
  if (!hasPermission(role, permission)) throw new TenantAccessError('Forbidden', 403, permission)

  const context: AuthorizedTenantContext = Object.freeze({
    tenantId,
    userId: session.user.email,
    [authorizedTenantBrand]: true as const,
  })
  contexts.set(context, permission)
  return context
}

/** Recheck the caller and effective role before storage/cache access; never trust a cast. */
export async function requireAuthorizedTenant(
  permission: Permission,
  context?: AuthorizedTenantContext,
): Promise<AuthorizedTenantContext> {
  const session = await verifySession()
  if (!session?.user?.email || !hasVerifiedIdentity(session)) throw new TenantAccessError('Unauthorized', 401)
  if (context === undefined) return authorizeTenant(permission)
  if (contexts.get(context) !== permission || context.userId !== session.user.email) {
    throw new TenantAccessError('Invalid tenant authorization context', 403)
  }
  const tenantId = await resolveRegisteredTenantId(context.tenantId)
  const role = await resolveRoleForSession(session, tenantId)
  if (role === null) throw new TenantAccessError('Forbidden', 403)
  if (!hasPermission(role, permission)) throw new TenantAccessError('Forbidden', 403, permission)
  return context
}

/** Authorization is bound to the verified (tenant, object ID) pair; a session without both is not authenticated. */
function hasVerifiedIdentity(session: { user?: { tenantId?: string; objectId?: string } | null }): boolean {
  return normalizeGuid(session.user?.tenantId) !== null && normalizeGuid(session.user?.objectId) !== null
}
