import type { NavArea } from '@/app/graph-explorer/nav-areas'

export type NavScope = 'powerPlatform'
export const ALL_NAV_SCOPES: readonly NavScope[] = ['powerPlatform']

// Preserve the source's Power Platform visibility grants. Navigation is not
// write authorization; API RBAC and upstream permissions remain authoritative.
export const ENTRA_ROLE_TO_NAV_SCOPES: Readonly<Record<string, readonly NavScope[]>> = {
  '62e90394-69f5-4237-9190-012177145e10': ALL_NAV_SCOPES,
  'f2ef992c-3afb-46b9-b7cf-a126ee74c451': ALL_NAV_SCOPES,
  '11648597-926c-4cf3-9c36-bcebb0ba8dcc': ALL_NAV_SCOPES,
  '44367163-eba1-44c3-98af-f5787879f96a': ALL_NAV_SCOPES,
}
export const AREA_REQUIRED_NAV_SCOPES: Readonly<Record<string, readonly NavScope[]>> = {
  'Power Platform': ALL_NAV_SCOPES,
}

export interface NavScopeClaims {
  directoryRoles?: readonly string[] | null
  appRoles?: readonly string[] | null
}

export function resolveNavScopesFromClaims(claims: NavScopeClaims): NavScope[] | null {
  if (claims.appRoles?.includes('PortalAdmin')) return null
  const roles = claims.directoryRoles ?? []
  if (!roles.length) return null
  return roles.some(role => ENTRA_ROLE_TO_NAV_SCOPES[role.toLowerCase()]?.includes('powerPlatform'))
    ? ['powerPlatform'] : []
}

export function encodeNavScopes(scopes: NavScope[] | null): string | undefined {
  return scopes === null ? undefined : scopes.includes('powerPlatform') ? 'p' : '-'
}

export function decodeNavScopes(encoded: unknown): NavScope[] | null {
  if (typeof encoded !== 'string' || !encoded.length) return null
  return encoded.includes('p') ? ['powerPlatform'] : []
}

export function isAreaVisible(areaName: string, scopes: NavScope[] | null): boolean {
  const required = AREA_REQUIRED_NAV_SCOPES[areaName]
  return scopes === null || !required || required.some(scope => scopes.includes(scope))
}

export function filterAreasByNavScopes<T extends Pick<NavArea, 'name'>>(
  areas: readonly T[], scopes: NavScope[] | null,
): T[] {
  return areas.filter(area => isAreaVisible(area.name, scopes))
}
