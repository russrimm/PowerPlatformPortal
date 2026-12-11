import type { Session } from 'next-auth'
import {
  applicableEntries, emailDomain, getOperatorTenantId, normalizeEmail, normalizeGuid, normalizeIdentifier,
} from '@/lib/identity'

export type PortalRole = 'admin' | 'operator' | 'viewer'

export type Permission =
  | 'portal.read'
  | 'portal.write'
  | 'rbac.view'
  | 'rbac.manage'
  | 'audit.view'
  | 'reports.view'

/**
 * Entra app role names, declared on the app registration manifest
 * (see docs/rbac-entra-app-roles.md). Any Entra `roles` claim value matching
 * one of these maps directly to the corresponding portal role.
 */
export const ENTRA_APP_ROLE_TO_PORTAL_ROLE: Record<string, PortalRole> = {
  PortalAdmin: 'admin',
  PortalOperator: 'operator',
  PortalViewer: 'viewer',
}

/**
 * Well-known Entra directory role template IDs (the `wids` claim).
 * Any user holding one of these Entra directory roles is auto-granted
 * the mapped portal role — no per-user config needed.
 *
 * Source: https://learn.microsoft.com/entra/identity/role-based-access-control/permissions-reference
 * These values are STABLE global IDs — same across every tenant.
 */
export const ENTRA_DIRECTORY_ROLE_TO_PORTAL_ROLE: Record<string, PortalRole> = {
  // Full-tenant admins → portal admin
  '62e90394-69f5-4237-9190-012177145e10': 'admin', // Global Administrator
  'e8611ab8-c189-46e8-94e1-60213ab1f814': 'admin', // Privileged Role Administrator

  // Broad operational admins → portal operator
  'f28a1f50-f6e7-4571-818b-6a12f2af6b6c': 'operator', // SharePoint Administrator
  '29232cdf-9323-42fd-ade2-1d097af3e4de': 'operator', // Exchange Administrator
  '69091246-20e8-4a56-aa4d-066075b2a7a8': 'operator', // Teams Administrator
  '966707d0-3269-4727-9be2-8c3a10f19b9d': 'operator', // Password Administrator
  '729827e3-9c14-49f7-bb1b-9608f156bbb8': 'operator', // Helpdesk Administrator
  'fe930be7-5e62-47db-91af-98c3a49a38b1': 'operator', // User Administrator
  '158c047a-c907-4556-b7ef-446551a6b5f7': 'operator', // Cloud Application Administrator
  '9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3': 'operator', // Application Administrator
  '194ae4cb-b126-40b2-bd5b-6091b380977d': 'operator', // Security Administrator
  '7495fdc4-34c4-4d15-a289-98788ce399fd': 'operator', // Azure Information Protection Administrator
  '3a2c62db-5318-420d-8d74-23affee5d9d5': 'operator', // Intune Administrator

  // Read-only admins → portal viewer
  'f2ef992c-3afb-46b9-b7cf-a126ee74c451': 'viewer', // Global Reader
  '5d6b6bb7-de71-4623-b4af-96380a352509': 'viewer', // Security Reader
}

interface RoleClaims {
  email?: string | null
  appRoles?: readonly string[] | null   // `roles` claim
  directoryRoles?: readonly string[] | null // `wids` claim
  groups?: readonly string[] | null     // `groups` claim (object IDs)
  /** Verified `tid`. Bootstrap lists apply only to the operator tenant unless an entry is scoped to this tenant. */
  tenantId?: string | null
  /** Verified `oid`, matched by the RBAC_*_OBJECT_IDS lists. */
  objectId?: string | null
  /** False when the token says the email is unverified; see isEmailTrusted(). */
  emailTrusted?: boolean
}

interface EnvIdentity {
  email?: string | null
  tenantId?: string | null
  objectId?: string | null
  emailTrusted?: boolean
}

const ROLE_RANK: Record<PortalRole, number> = { admin: 3, operator: 2, viewer: 1 }
function pickHigher(a: PortalRole | undefined, b: PortalRole | undefined): PortalRole | undefined {
  if (!a) return b
  if (!b) return a
  return ROLE_RANK[a] >= ROLE_RANK[b] ? a : b
}

const ROLE_PERMISSIONS: Record<PortalRole, Array<Permission | '*'> > = {
  admin: ['*'],
  operator: ['portal.read', 'portal.write', 'rbac.view', 'audit.view', 'reports.view'],
  viewer: ['portal.read', 'reports.view']
}

const ROLE_PRIORITY: PortalRole[] = ['admin', 'operator', 'viewer']

function getDefaultRole(): PortalRole {
  const envRole = (process.env.RBAC_DEFAULT_ROLE || '').toLowerCase()
  if (envRole === 'operator' || envRole === 'viewer' || envRole === 'admin') {
    return envRole
  }
  return 'viewer'
}

export function getPermissionsForRole(role: PortalRole): Array<Permission | '*'> {
  return ROLE_PERMISSIONS[role] || []
}

// Typed as a record so adding a Permission without listing it here fails the build.
const KNOWN_PERMISSIONS: Record<Permission, true> = {
  'portal.read': true,
  'portal.write': true,
  'rbac.view': true,
  'rbac.manage': true,
  'audit.view': true,
  'reports.view': true,
}

export const PORTAL_PERMISSIONS = Object.keys(KNOWN_PERMISSIONS) as Permission[]

export const PORTAL_ROLE_LABELS: Record<PortalRole, string> = {
  viewer: 'Portal Viewer',
  operator: 'Portal Operator',
  admin: 'Portal Admin',
}

export function isPortalPermission(value: unknown): value is Permission {
  return typeof value === 'string' && Object.hasOwn(KNOWN_PERMISSIONS, value)
}

/** Roles that include a permission, least privileged first. Read from the same table the server enforces. */
export function getRolesWithPermission(permission: Permission): PortalRole[] {
  return (['viewer', 'operator', 'admin'] as const).filter(role => hasPermission(role, permission))
}

export function hasPermission(role: PortalRole, permission: Permission): boolean {
  const permissions = getPermissionsForRole(role)
  return permissions.includes('*') || permissions.includes(permission)
}

export function hasPermissionForSession(session: Session | null, permission: Permission): boolean {
  const role = getRoleFromSession(session)
  return hasPermission(role, permission)
}

export function getRoleFromSession(session: Session | null): PortalRole {
  const role = session?.user?.role
  if (role === 'admin' || role === 'operator' || role === 'viewer') {
    return role
  }
  return getDefaultRole()
}

/**
 * Role from the RBAC_*_EMAILS, _DOMAINS and _OBJECT_IDS bootstrap lists, else
 * the default role. The lists apply only to identities whose verified tenant is
 * the operator tenant (HOME_TENANT_ID), or to entries explicitly scoped as
 * `<tenant-guid>:<value>`. A missing or malformed tenant fails closed.
 */
export function resolveEnvRoleForIdentity(identity: EnvIdentity): PortalRole {
  const tenantId = normalizeGuid(identity.tenantId)
  if (!tenantId) return getDefaultRole()
  const operator = getOperatorTenantId()
  const email = identity.emailTrusted === false ? null : normalizeEmail(identity.email)
  const domain = email ? emailDomain(email) : ''
  const objectId = normalizeGuid(identity.objectId)

  for (const role of ROLE_PRIORITY) {
    const key = role.toUpperCase()
    const entries = (list: string, normalize: (value: string) => string | null) =>
      applicableEntries(process.env[`RBAC_${key}_${list}`], tenantId, operator, normalize, `RBAC_${key}_${list}`)
    if (
      (email && entries('EMAILS', normalizeEmail).includes(email))
      || (domain && entries('DOMAINS', normalizeIdentifier).includes(domain))
      || (objectId && entries('OBJECT_IDS', normalizeGuid).includes(objectId))
    ) return role
  }

  return getDefaultRole()
}

/** Email bootstrap lookup bound to the verified tenant. Without a tenant it fails closed to the default role. */
export function resolveRoleForEmail(email?: string | null, tenantId?: string | null): PortalRole {
  return resolveEnvRoleForIdentity({ email, tenantId })
}

/**
 * Resolve a signed-in user's portal role by combining every available signal
 * from their verified Entra token. Highest-privilege source wins.
 *
 * App-role and directory-role claims are issued by the user's own tenant, so
 * the resulting role is valid for that tenant's context only (see
 * resolveTenantAccess in rbac/tenant-rbac.ts). The group, email, domain and
 * object-ID bootstrap lists are additionally bound to the verified tenant.
 *
 * Order (highest wins):
 *   1. Entra `roles` app-role claim mapped via ENTRA_APP_ROLE_TO_PORTAL_ROLE
 *   2. Entra `wids` directory-role claim mapped via ENTRA_DIRECTORY_ROLE_TO_PORTAL_ROLE
 *   3. Entra `groups` claim mapped via RBAC_ADMIN_GROUPS / RBAC_OPERATOR_GROUPS / RBAC_VIEWER_GROUPS env vars
 *   4. Email, domain and object-ID env-var mapping (resolveEnvRoleForIdentity)
 *   5. RBAC_DEFAULT_ROLE (or 'viewer')
 */
export function resolveRoleFromClaims(claims: RoleClaims): PortalRole {
  let winner: PortalRole | undefined

  // 1) App roles
  for (const r of claims.appRoles ?? []) {
    winner = pickHigher(winner, ENTRA_APP_ROLE_TO_PORTAL_ROLE[r])
  }

  // 2) Directory roles (wids)
  for (const w of claims.directoryRoles ?? []) {
    winner = pickHigher(winner, ENTRA_DIRECTORY_ROLE_TO_PORTAL_ROLE[w])
  }

  // 3) Group membership via env vars (group object IDs), bound to the verified tenant
  const tenantId = normalizeGuid(claims.tenantId)
  if (tenantId && claims.groups && claims.groups.length > 0) {
    const operator = getOperatorTenantId()
    const groupSet = new Set(claims.groups.map(g => normalizeGuid(g)).filter((g): g is string => !!g))
    const inGroup = (role: 'ADMIN' | 'OPERATOR' | 'VIEWER') =>
      applicableEntries(process.env[`RBAC_${role}_GROUPS`], tenantId, operator, normalizeGuid, `RBAC_${role}_GROUPS`)
        .some(g => groupSet.has(g))
    if (inGroup('ADMIN')) winner = pickHigher(winner, 'admin')
    else if (inGroup('OPERATOR')) winner = pickHigher(winner, 'operator')
    else if (inGroup('VIEWER')) winner = pickHigher(winner, 'viewer')
  }

  if (winner) return winner

  // 4) Email, domain and object-ID bootstrap lists; step 5 (the default role) is their fallback.
  return resolveEnvRoleForIdentity(claims)
}
