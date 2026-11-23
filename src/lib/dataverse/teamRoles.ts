import 'server-only'

import { FORMATTED, annotation, numberOrNull, readDataversePages, stringOrNull } from './paging'
import { DataverseApiError, dvFetch } from './securityRoles'
import { type TeamKind, teamKindFromType } from './userAccess'

export interface TeamSummary {
  teamId: string
  name: string
  teamType: number | null
  kind: TeamKind
  businessUnitId: string | null
  businessUnitName: string | null
  entraObjectId: string | null
}

export interface TeamRole {
  roleId: string
  name: string
  isManaged: boolean
  businessUnitId: string | null
  businessUnitName: string | null
}

/** Access teams grant record-level access only and cannot hold security roles. */
export function teamCanHoldRoles(kind: TeamKind): boolean {
  return kind === 'owner' || kind === 'entraSecurityGroup' || kind === 'microsoft365Group'
}

/** Membership of Entra group teams is synchronized from Microsoft Entra ID. */
export function isEntraGroupTeam(teamType: number | null): boolean {
  return teamType === 2 || teamType === 3
}

const ROLE_SELECT = 'roleid,name,ismanaged,_businessunitid_value'

function mapRole(row: Record<string, unknown>): TeamRole {
  return {
    roleId: String(row.roleid ?? ''),
    name: stringOrNull(row.name) ?? '',
    isManaged: row.ismanaged === true,
    businessUnitId: stringOrNull(row._businessunitid_value),
    businessUnitName: annotation(row, '_businessunitid_value', FORMATTED),
  }
}

export async function getTeamSummary(
  instanceUrl: string,
  token: string,
  teamId: string,
): Promise<TeamSummary | null> {
  let row: Record<string, unknown> | null
  try {
    row = await dvFetch<Record<string, unknown>>(
      instanceUrl,
      token,
      `/teams(${teamId})?$select=teamid,name,teamtype,azureactivedirectoryobjectid,_businessunitid_value`,
      { headers: { Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"' } },
    )
  } catch (error) {
    if (error instanceof DataverseApiError && error.status === 404) return null
    throw error
  }
  if (!row?.teamid) return null
  const teamType = numberOrNull(row.teamtype)
  return {
    teamId: String(row.teamid),
    name: stringOrNull(row.name) ?? '',
    teamType,
    kind: teamKindFromType(teamType),
    businessUnitId: stringOrNull(row._businessunitid_value),
    businessUnitName: annotation(row, '_businessunitid_value', FORMATTED),
    entraObjectId: stringOrNull(row.azureactivedirectoryobjectid),
  }
}

export async function listTeamRoles(instanceUrl: string, token: string, teamId: string) {
  const page = await readDataversePages<Record<string, unknown>>(
    instanceUrl,
    token,
    `/teams(${teamId})/teamroles_association?${new URLSearchParams({ $select: ROLE_SELECT, $orderby: 'name asc' })}`,
  )
  return { items: page.items.map(mapRole), truncated: page.truncated }
}

/**
 * Roles a team can be assigned. By default Dataverse only accepts a role from
 * the team's own business unit, so the picker is limited to that unit.
 */
export async function listBusinessUnitRoles(instanceUrl: string, token: string, businessUnitId: string) {
  const qp = new URLSearchParams({
    $select: ROLE_SELECT,
    $filter: `_businessunitid_value eq ${businessUnitId}`,
    $orderby: 'name asc',
  })
  const page = await readDataversePages<Record<string, unknown>>(instanceUrl, token, `/roles?${qp.toString()}`)
  return { items: page.items.map(mapRole), truncated: page.truncated }
}

export async function associateTeamRole(instanceUrl: string, token: string, teamId: string, roleId: string) {
  const base = `${instanceUrl.replace(/\/+$/, '')}/api/data/v9.2`
  await dvFetch(instanceUrl, token, `/teams(${teamId})/teamroles_association/$ref`, {
    method: 'POST',
    body: JSON.stringify({ '@odata.id': `${base}/roles(${roleId})` }),
  })
}

export async function disassociateTeamRole(instanceUrl: string, token: string, teamId: string, roleId: string) {
  await dvFetch(instanceUrl, token, `/teams(${teamId})/teamroles_association(${roleId})/$ref`, {
    method: 'DELETE',
  })
}
