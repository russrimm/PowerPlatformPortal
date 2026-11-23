export interface PowerPlatformEnvironment {
  id: string
  name: string
  properties?: {
    displayName?: string
    linkedEnvironmentMetadata?: {
      instanceUrl?: string
    }
  }
}

export function environmentKey(env: PowerPlatformEnvironment): string {
  return env.id || env.name
}

export function environmentLabel(env: PowerPlatformEnvironment): string {
  return env.properties?.displayName || env.name
}

export function environmentInstanceUrl(env: PowerPlatformEnvironment): string | undefined {
  return env.properties?.linkedEnvironmentMetadata?.instanceUrl
}

export interface SecurityRole {
  roleId: string
  name: string
  description: string | null
  isManaged: boolean
  isCustomizable: boolean
  canBeDeleted: boolean
  businessUnitId: string | null
  businessUnitName: string | null
  roleTemplateId: string | null
  createdOn: string | null
  modifiedOn: string | null
}

export type PrivilegeDepth = 'Basic' | 'Local' | 'Deep' | 'Global'
export type PrivilegeDepthOrNone = PrivilegeDepth | 'None'

export interface RolePrivilege {
  privilegeId: string
  privilegeName: string
  depth: PrivilegeDepth
}

export interface TablePrivilege {
  privilegeId: string
  name: string
  privilegeType: string
  canBeBasic: boolean
  canBeLocal: boolean
  canBeDeep: boolean
  canBeGlobal: boolean
}

export interface TableWithPrivileges {
  logicalName: string
  displayName: string
  isCustom: boolean
  privileges: TablePrivilege[]
}

/** Column order matches the Dataverse security role editor. */
export const PRIVILEGE_TYPES = [
  'Create',
  'Read',
  'Write',
  'Delete',
  'Append',
  'AppendTo',
  'Assign',
  'Share',
] as const

export const DEPTH_LABELS: Record<PrivilegeDepthOrNone, string> = {
  None: 'None',
  Basic: 'User',
  Local: 'Business Unit',
  Deep: 'Parent: Child BU',
  Global: 'Organization',
}

export const DEPTH_SHORT_LABELS: Record<PrivilegeDepthOrNone, string> = {
  None: '—',
  Basic: 'U',
  Local: 'BU',
  Deep: 'P:C',
  Global: 'Org',
}

export function allowedDepths(privilege: TablePrivilege): PrivilegeDepth[] {
  const depths: PrivilegeDepth[] = []
  if (privilege.canBeBasic) depths.push('Basic')
  if (privilege.canBeLocal) depths.push('Local')
  if (privilege.canBeDeep) depths.push('Deep')
  if (privilege.canBeGlobal) depths.push('Global')
  return depths
}

const SESSION_EXPIRED_MESSAGE =
  'Your sign-in session expired or needs to be renewed. Reload the page and sign in again, then retry.'

export async function readError(res: Response, fallback: string): Promise<string> {
  let error: string | undefined
  try {
    const body = (await res.json()) as { error?: string }
    error = body.error
  } catch {
    // Non-JSON body; fall through to the status-based message.
  }

  // A 401 here is an authentication problem, never a Dataverse privilege problem.
  // The raw payloads ('Unauthorized' from verifyAuth, 'reauth_required' from a
  // delegated-token failure) read like an access denial, so replace them with
  // something the admin can act on.
  if (res.status === 401) return SESSION_EXPIRED_MESSAGE

  return error || `${fallback} (HTTP ${res.status})`
}
