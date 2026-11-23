import 'server-only'

/**
 * Dataverse security role helpers.
 *
 * Privilege GUIDs are only stable for out-of-box tables. Custom-table privileges
 * get different GUIDs in every environment, so cross-environment copy always maps
 * privileges by their unique `name` (for example `prvCreatenew_invoice`) and
 * re-resolves the GUID in the target environment.
 */

export type PrivilegeDepthName = 'Basic' | 'Local' | 'Deep' | 'Global'

export const PRIVILEGE_DEPTHS: readonly PrivilegeDepthName[] = ['Basic', 'Local', 'Deep', 'Global']

/** PrivilegeDepth enum values as returned by the Web API when serialized as a number. */
const DEPTH_BY_VALUE: Record<number, PrivilegeDepthName> = {
  0: 'Basic',
  1: 'Local',
  2: 'Deep',
  3: 'Global',
}

export function normalizeDepth(value: unknown): PrivilegeDepthName | null {
  if (typeof value === 'number') return DEPTH_BY_VALUE[value] ?? null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return PRIVILEGE_DEPTHS.find((d) => d.toLowerCase() === trimmed.toLowerCase()) ?? null
}

export interface RolePrivilege {
  privilegeId: string
  privilegeName: string
  depth: PrivilegeDepthName
}

export interface SecurityRoleSummary {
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

export interface TablePrivilegeMetadata {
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
  privileges: TablePrivilegeMetadata[]
}

export class DataverseApiError extends Error {
  readonly status: number
  readonly details: unknown

  constructor(message: string, status: number, details: unknown) {
    super(message)
    this.name = 'DataverseApiError'
    this.status = status
    this.details = details
  }
}

function apiBase(instanceUrl: string): string {
  return `${instanceUrl.replace(/\/+$/, '')}/api/data/v9.2`
}

function parseBody(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return { raw: text.slice(0, 2000) }
  }
}

/**
 * Issue a Dataverse Web API request and return the parsed JSON body (or `null` for 204).
 * Throws {@link DataverseApiError} on non-2xx so callers can surface upstream status codes.
 */
export async function dvFetch<T = unknown>(
  instanceUrl: string,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<T | null> {
  const res = await fetch(`${apiBase(instanceUrl)}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      ...(init.headers ?? {}),
    },
  })

  const body = parseBody(await res.text())

  if (!res.ok) {
    const message =
      (body as { error?: { message?: string } } | null)?.error?.message ??
      `Dataverse request failed (${res.status})`
    throw new DataverseApiError(message, res.status, body)
  }

  return (body as T) ?? null
}

/** OData string literal escaping — single quotes are doubled. */
function odataQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export async function getRootBusinessUnitId(instanceUrl: string, token: string): Promise<string> {
  const json = await dvFetch<{ value?: { businessunitid?: string }[] }>(
    instanceUrl,
    token,
    '/businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value eq null&$top=1',
  )
  const id = json?.value?.[0]?.businessunitid
  if (!id) throw new Error('Could not resolve the root business unit for this environment')
  return id
}

export async function listSecurityRoles(
  instanceUrl: string,
  token: string,
): Promise<SecurityRoleSummary[]> {
  const qp = new URLSearchParams({
    $select:
      'roleid,name,description,ismanaged,iscustomizable,canbedeleted,roletemplateid,createdon,modifiedon',
    // Roles are replicated into every business unit. Only root-BU roles are the
    // editable definitions; the per-BU copies inherit privilege changes automatically.
    $filter: '_parentroleid_value eq null',
    $expand: 'businessunitid($select=businessunitid,name)',
    $orderby: 'name asc',
  })

  const json = await dvFetch<{ value?: Record<string, unknown>[] }>(
    instanceUrl,
    token,
    `/roles?${qp.toString()}`,
  )

  return (json?.value ?? []).map((r) => {
    const bu = r.businessunitid as { businessunitid?: string; name?: string } | null
    const customizable = r.iscustomizable as { Value?: boolean } | null
    const deletable = r.canbedeleted as { Value?: boolean } | null
    return {
      roleId: String(r.roleid),
      name: String(r.name ?? ''),
      description: (r.description as string | null) ?? null,
      isManaged: Boolean(r.ismanaged),
      isCustomizable: customizable?.Value !== false,
      canBeDeleted: deletable?.Value !== false,
      businessUnitId: bu?.businessunitid ?? null,
      businessUnitName: bu?.name ?? null,
      roleTemplateId: (r.roletemplateid as string | null) ?? null,
      createdOn: (r.createdon as string | null) ?? null,
      modifiedOn: (r.modifiedon as string | null) ?? null,
    }
  })
}

export async function getSecurityRole(
  instanceUrl: string,
  token: string,
  roleId: string,
): Promise<{ roleId: string; name: string; description: string | null; isInherited: 0 | 1 } | null> {
  const json = await dvFetch<Record<string, unknown>>(
    instanceUrl,
    token,
    `/roles(${roleId})?$select=roleid,name,description,isinherited`,
  )
  if (!json?.roleid) return null
  return {
    roleId: String(json.roleid),
    name: String(json.name ?? ''),
    description: (json.description as string | null) ?? null,
    isInherited: json.isinherited === 0 ? 0 : 1,
  }
}

export async function findRoleByName(
  instanceUrl: string,
  token: string,
  name: string,
): Promise<{ roleId: string; name: string } | null> {
  const qp = new URLSearchParams({
    $select: 'roleid,name',
    $filter: `name eq ${odataQuote(name)} and _parentroleid_value eq null`,
    $top: '1',
  })
  const json = await dvFetch<{ value?: { roleid?: string; name?: string }[] }>(
    instanceUrl,
    token,
    `/roles?${qp.toString()}`,
  )
  const row = json?.value?.[0]
  if (!row?.roleid) return null
  return { roleId: row.roleid, name: row.name ?? name }
}

export interface CreateRoleInput {
  name: string
  description?: string | null
  businessUnitId?: string | null
  /** 0 = team privileges only, 1 = direct user (Basic) access level and team privileges. */
  isInherited?: 0 | 1
}

export async function createSecurityRole(
  instanceUrl: string,
  token: string,
  input: CreateRoleInput,
): Promise<string> {
  const businessUnitId = input.businessUnitId ?? (await getRootBusinessUnitId(instanceUrl, token))

  const payload: Record<string, unknown> = {
    name: input.name,
    'businessunitid@odata.bind': `/businessunits(${businessUnitId})`,
  }
  if (input.description) payload.description = input.description
  if (input.isInherited !== undefined) payload.isinherited = input.isInherited

  const res = await fetch(`${apiBase(instanceUrl)}/roles`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
    body: JSON.stringify(payload),
  })

  if (!res.ok) {
    const details = parseBody(await res.text())
    const message =
      (details as { error?: { message?: string } } | null)?.error?.message ??
      `Failed to create security role (${res.status})`
    throw new DataverseApiError(message, res.status, details)
  }

  const entityId = res.headers.get('OData-EntityId') ?? ''
  const match = entityId.match(/roles\(([0-9a-f-]{36})\)/i)
  if (!match) {
    throw new Error('The security role was created but its ID could not be read from the response')
  }
  return match[1]
}

export async function updateSecurityRole(
  instanceUrl: string,
  token: string,
  roleId: string,
  patch: { name?: string; description?: string | null },
): Promise<void> {
  const payload: Record<string, unknown> = {}
  if (patch.name !== undefined) payload.name = patch.name
  if (patch.description !== undefined) payload.description = patch.description
  if (Object.keys(payload).length === 0) return

  await dvFetch(instanceUrl, token, `/roles(${roleId})`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

export async function retrieveRolePrivileges(
  instanceUrl: string,
  token: string,
  roleId: string,
): Promise<RolePrivilege[]> {
  const json = await dvFetch<{ RolePrivileges?: Record<string, unknown>[] }>(
    instanceUrl,
    token,
    `/RetrieveRolePrivilegesRole(RoleId=${roleId})`,
  )

  return (json?.RolePrivileges ?? [])
    .map((p) => {
      const depth = normalizeDepth(p.Depth)
      const privilegeId = p.PrivilegeId ? String(p.PrivilegeId) : ''
      if (!depth || !privilegeId) return null
      return {
        privilegeId,
        privilegeName: p.PrivilegeName ? String(p.PrivilegeName) : '',
        depth,
      }
    })
    .filter((p): p is RolePrivilege => p !== null)
}

/**
 * Fill in privilege names for role privileges whose `PrivilegeName` came back empty,
 * so the copy operation always has a name to map on.
 */
export async function hydratePrivilegeNames(
  instanceUrl: string,
  token: string,
  privileges: RolePrivilege[],
): Promise<RolePrivilege[]> {
  const missingIds = privileges.filter((p) => !p.privilegeName).map((p) => p.privilegeId)
  if (missingIds.length === 0) return privileges

  const nameById = new Map<string, string>()
  const CHUNK = 40
  for (let i = 0; i < missingIds.length; i += CHUNK) {
    const chunk = missingIds.slice(i, i + CHUNK)
    const filter = chunk.map((id) => `privilegeid eq ${id}`).join(' or ')
    const qp = new URLSearchParams({ $select: 'privilegeid,name', $filter: filter })
    const json = await dvFetch<{ value?: { privilegeid?: string; name?: string }[] }>(
      instanceUrl,
      token,
      `/privileges?${qp.toString()}`,
    )
    for (const row of json?.value ?? []) {
      if (row.privilegeid && row.name) nameById.set(row.privilegeid.toLowerCase(), row.name)
    }
  }

  return privileges.map((p) =>
    p.privilegeName ? p : { ...p, privilegeName: nameById.get(p.privilegeId.toLowerCase()) ?? '' },
  )
}

/**
 * Resolve privilege GUIDs in the target environment from their unique names.
 * Names that do not exist upstream are returned in `missing` rather than throwing,
 * so a copy can complete with a partial-success report.
 */
export async function resolvePrivilegeIdsByName(
  instanceUrl: string,
  token: string,
  names: string[],
): Promise<{ found: Map<string, string>; missing: string[] }> {
  const unique = Array.from(new Set(names.filter(Boolean)))
  const found = new Map<string, string>()

  // Dataverse caps URL length, so batch the `name eq '..' or ..` filter.
  const CHUNK = 40
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK)
    const filter = chunk.map((n) => `name eq ${odataQuote(n)}`).join(' or ')
    const qp = new URLSearchParams({ $select: 'privilegeid,name', $filter: filter })
    const json = await dvFetch<{ value?: { privilegeid?: string; name?: string }[] }>(
      instanceUrl,
      token,
      `/privileges?${qp.toString()}`,
    )
    for (const row of json?.value ?? []) {
      if (row.name && row.privilegeid) found.set(row.name, row.privilegeid)
    }
  }

  return { found, missing: unique.filter((n) => !found.has(n)) }
}

/**
 * Replace the role's entire privilege set. Dataverse has no partial-update message
 * that also removes privileges, so callers must always pass the complete desired set.
 */
export async function replaceRolePrivileges(
  instanceUrl: string,
  token: string,
  roleId: string,
  privileges: { privilegeId: string; depth: PrivilegeDepthName }[],
): Promise<void> {
  await dvFetch(
    instanceUrl,
    token,
    `/roles(${roleId})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`,
    {
      method: 'POST',
      body: JSON.stringify({
        Privileges: privileges.map((p) => ({ PrivilegeId: p.privilegeId, Depth: p.depth })),
      }),
    },
  )
}

/**
 * Table (entity) privilege metadata used to render the permission matrix and to map
 * a privilege back to the table it belongs to.
 */
export async function listTablePrivilegeMetadata(
  instanceUrl: string,
  token: string,
): Promise<TableWithPrivileges[]> {
  const qp = new URLSearchParams({
    $select: 'LogicalName,DisplayName,IsCustomEntity,IsPrivate,IsIntersect,Privileges',
  })

  const json = await dvFetch<{ value?: Record<string, unknown>[] }>(
    instanceUrl,
    token,
    `/EntityDefinitions?${qp.toString()}`,
  )

  const tables: TableWithPrivileges[] = []
  for (const entity of json?.value ?? []) {
    if (entity.IsPrivate === true || entity.IsIntersect === true) continue

    const rawPrivileges = (entity.Privileges as Record<string, unknown>[] | undefined) ?? []
    if (rawPrivileges.length === 0) continue

    const logicalName = String(entity.LogicalName ?? '')
    if (!logicalName) continue

    const label = entity.DisplayName as
      | { UserLocalizedLabel?: { Label?: string } | null }
      | null
      | undefined

    tables.push({
      logicalName,
      displayName: label?.UserLocalizedLabel?.Label || logicalName,
      isCustom: Boolean(entity.IsCustomEntity),
      privileges: rawPrivileges
        .filter((p) => p.PrivilegeId && p.Name)
        .map((p) => ({
          privilegeId: String(p.PrivilegeId),
          name: String(p.Name),
          privilegeType: String(p.PrivilegeType ?? 'None'),
          canBeBasic: Boolean(p.CanBeBasic),
          canBeLocal: Boolean(p.CanBeLocal),
          canBeDeep: Boolean(p.CanBeDeep),
          canBeGlobal: Boolean(p.CanBeGlobal),
        })),
    })
  }

  tables.sort((a, b) => a.displayName.localeCompare(b.displayName))
  return tables
}
