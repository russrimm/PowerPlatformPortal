import 'server-only'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { createLogger } from '@/lib/logger'

import {
  FORMATTED,
  LOOKUP_TABLE,
  annotation,
  numberOrNull,
  readDataversePages,
  stringOrNull,
} from './paging'
import { DataverseApiError, dvFetch } from './securityRoles'

const log = createLogger('[dataverse-user-access]')

/** Owner and Entra group teams can hold security roles and record shares; access teams cannot hold roles. */
const MAX_ROLE_SOURCE_TEAMS = 50
const TEAM_CONCURRENCY = 4
const SHARE_PRINCIPAL_CHUNK = 20
const MAX_SHARE_PAGES_PER_CHUNK = 4
const USER_SEARCH_LIMIT = 25

import type {
  AccessSection,
  DataverseUserDetail,
  DataverseUserSummary,
  EffectiveRole,
  FieldSecurityProfileAssignment,
  RecordShare,
  SectionStatus,
  TeamKind,
  UserAccessResult,
  UserTeam,
} from './userAccessTypes'

export type {
  AccessSection,
  DataverseUserDetail,
  DataverseUserSummary,
  EffectiveRole,
  FieldSecurityProfileAssignment,
  RecordShare,
  SectionStatus,
  TeamKind,
  UserAccessResult,
  UserTeam,
}

/** Access-right flags from the Dataverse `AccessRights` enum. */
const ACCESS_RIGHTS: ReadonlyArray<readonly [number, string]> = [
  [1, 'Read'],
  [2, 'Write'],
  [4, 'Append'],
  [16, 'Append To'],
  [32, 'Create'],
  [65536, 'Delete'],
  [262144, 'Share'],
  [524288, 'Assign'],
]

export function decodeAccessRights(mask: number | null): string[] {
  if (!mask) return []
  return ACCESS_RIGHTS.filter(([flag]) => (mask & flag) === flag).map(([, label]) => label)
}

export function teamKindFromType(teamType: number | null): TeamKind {
  switch (teamType) {
    case 0: return 'owner'
    case 1: return 'access'
    case 2: return 'entraSecurityGroup'
    case 3: return 'microsoft365Group'
    default: return 'unknown'
  }
}

/**
 * Dataverse `contains()` is evaluated as SQL LIKE, so `%`, `_`, and `[` are
 * wildcards. Bracket them to match literally, then double single quotes for
 * the OData string literal.
 */
export function toODataContainsLiteral(term: string): string {
  const likeEscaped = term.replace(/[[%_]/g, (c) => `[${c}]`)
  return `'${likeEscaped.replace(/'/g, "''")}'`
}

class SectionFailure extends Error {
  constructor(readonly status: 'denied' | 'failed') {
    super(status)
  }
}

function classifyFailure(error: unknown, label: string): 'denied' | 'failed' {
  if (isDelegatedAuthRequiredError(error)) throw error
  if (error instanceof DataverseApiError && error.status === 401) throw error
  if (error instanceof SectionFailure) return error.status
  const status = error instanceof DataverseApiError ? error.status : undefined
  if (status === 403) {
    log.debug(`${label}: access denied by Dataverse`)
    return 'denied'
  }
  log.warn(`${label}: request failed`, { status: status ?? 'error' })
  return 'failed'
}

async function section<T>(
  label: string,
  load: () => Promise<{ items: T[]; truncated?: boolean; partial?: boolean }>,
): Promise<AccessSection<T>> {
  try {
    const result = await load()
    if (result.partial) return { status: 'partial', items: result.items }
    return { status: result.truncated ? 'truncated' : 'ok', items: result.items }
  } catch (error) {
    return { status: classifyFailure(error, label), items: [] }
  }
}

function mapUserSummary(row: Record<string, unknown>): DataverseUserSummary {
  return {
    id: String(row.systemuserid ?? ''),
    fullName: stringOrNull(row.fullname) ?? '',
    email: stringOrNull(row.internalemailaddress),
    domainName: stringOrNull(row.domainname),
    businessUnitId: stringOrNull(row._businessunitid_value),
    businessUnitName: annotation(row, '_businessunitid_value', FORMATTED),
    isDisabled: row.isdisabled === true,
    accessMode: annotation(row, 'accessmode', FORMATTED),
  }
}

function mapUser(row: Record<string, unknown>): DataverseUserDetail {
  return { ...mapUserSummary(row), entraObjectId: stringOrNull(row.azureactivedirectoryobjectid) }
}

const USER_SELECT =
  'systemuserid,fullname,internalemailaddress,domainname,isdisabled,accessmode,_businessunitid_value'

export async function searchDataverseUsers(
  instanceUrl: string,
  token: string,
  term: string,
): Promise<{ items: DataverseUserSummary[]; truncated: boolean }> {
  const literal = toODataContainsLiteral(term)
  const qp = new URLSearchParams({
    $select: USER_SELECT,
    $filter: `contains(fullname,${literal}) or contains(internalemailaddress,${literal}) or contains(domainname,${literal})`,
    $orderby: 'fullname asc',
    $top: String(USER_SEARCH_LIMIT + 1),
  })
  const { items } = await readDataversePages<Record<string, unknown>>(
    instanceUrl,
    token,
    `/systemusers?${qp.toString()}`,
    { maxPages: 1, pageSize: USER_SEARCH_LIMIT + 1 },
  )
  const users = items.map(mapUserSummary)
  return { items: users.slice(0, USER_SEARCH_LIMIT), truncated: users.length > USER_SEARCH_LIMIT }
}

function mapRole(
  row: Record<string, unknown>,
  source: 'direct' | 'team',
  team?: UserTeam,
): EffectiveRole {
  return {
    roleId: String(row.roleid ?? ''),
    name: stringOrNull(row.name) ?? '',
    businessUnitId: stringOrNull(row._businessunitid_value),
    businessUnitName: annotation(row, '_businessunitid_value', FORMATTED),
    isManaged: row.ismanaged === true,
    source,
    teamId: team?.teamId ?? null,
    teamName: team?.name ?? null,
    teamKind: team?.kind ?? null,
  }
}

function mapTeam(row: Record<string, unknown>): UserTeam {
  const teamType = numberOrNull(row.teamtype)
  return {
    teamId: String(row.teamid ?? ''),
    name: stringOrNull(row.name) ?? '',
    kind: teamKindFromType(teamType),
    teamType,
    businessUnitId: stringOrNull(row._businessunitid_value),
    businessUnitName: annotation(row, '_businessunitid_value', FORMATTED),
    entraObjectId: stringOrNull(row.azureactivedirectoryobjectid),
    isDefault: row.isdefault === true,
    regardingRecordId: stringOrNull(row._regardingobjectid_value),
    regardingRecordName: annotation(row, '_regardingobjectid_value', FORMATTED),
    regardingTable: annotation(row, '_regardingobjectid_value', LOOKUP_TABLE),
    templateId: stringOrNull(row._teamtemplateid_value),
    templateName: annotation(row, '_teamtemplateid_value', FORMATTED),
  }
}

const ROLE_SELECT = 'roleid,name,ismanaged,_businessunitid_value'
const TEAM_SELECT =
  'teamid,name,teamtype,isdefault,azureactivedirectoryobjectid,_businessunitid_value,_regardingobjectid_value,_teamtemplateid_value'
const PROFILE_SELECT = 'fieldsecurityprofileid,name'

/** Run `worker` over `items` with at most `limit` in flight. */
async function mapBounded<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let index = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++
      results[current] = await worker(items[current])
    }
  })
  await Promise.all(runners)
  return results
}

type TeamSubResult<T> = { team: UserTeam; items: T[]; truncated: boolean } | { team: UserTeam; failure: 'denied' | 'failed' }

async function perTeam<T>(
  label: string,
  teams: UserTeam[],
  load: (team: UserTeam) => Promise<{ items: T[]; truncated: boolean }>,
): Promise<TeamSubResult<T>[]> {
  return mapBounded(teams, TEAM_CONCURRENCY, async (team) => {
    try {
      const result = await load(team)
      return { team, ...result }
    } catch (error) {
      return { team, failure: classifyFailure(error, label) }
    }
  })
}

function combine<T>(
  direct: { items: T[]; truncated: boolean } | null,
  teamResults: TeamSubResult<T>[],
  capped: boolean,
): { items: T[]; truncated: boolean; partial: boolean } {
  const items = [...(direct?.items ?? [])]
  let truncated = capped || Boolean(direct?.truncated)
  const failures: Array<'denied' | 'failed'> = []
  for (const result of teamResults) {
    if ('failure' in result) failures.push(result.failure)
    else {
      items.push(...result.items)
      truncated ||= result.truncated
    }
  }
  if (failures.length > 0 && items.length === 0 && !direct) {
    throw new SectionFailure(failures.every((f) => f === 'denied') ? 'denied' : 'failed')
  }
  return { items, truncated, partial: failures.length > 0 }
}

/**
 * Collect a user's effective Dataverse access. Each section reports its own
 * status so a denied or failed read is never presented as "no access".
 *
 * Returns `null` when the user does not exist in the environment.
 */
export async function getDataverseUserAccess(
  instanceUrl: string,
  token: string,
  userId: string,
): Promise<UserAccessResult | null> {
  let userRow: Record<string, unknown> | null
  try {
    userRow = await dvFetch<Record<string, unknown>>(
      instanceUrl,
      token,
      `/systemusers(${userId})?$select=${USER_SELECT},azureactivedirectoryobjectid`,
      { headers: { Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"' } },
    )
  } catch (error) {
    if (error instanceof DataverseApiError && error.status === 404) return null
    throw error
  }
  if (!userRow?.systemuserid) return null
  const user = mapUser(userRow)

  const [directRoles, teams] = await Promise.all([
    section('direct roles', async () => {
      const result = await readDataversePages<Record<string, unknown>>(
        instanceUrl,
        token,
        `/systemusers(${userId})/systemuserroles_association?$select=${ROLE_SELECT}`,
      )
      return { items: result.items.map((row) => mapRole(row, 'direct')), truncated: result.truncated }
    }),
    section('team memberships', async () => {
      const result = await readDataversePages<Record<string, unknown>>(
        instanceUrl,
        token,
        `/systemusers(${userId})/teammembership_association?$select=${TEAM_SELECT}`,
      )
      return { items: result.items.map(mapTeam), truncated: result.truncated }
    }),
  ])

  const teamsUnavailable = teams.status === 'denied' || teams.status === 'failed'
  const unavailable = <T>(): AccessSection<T> => ({ status: teams.status, items: [] })

  // Owner and Entra group teams confer roles, field profiles, and shares to their members.
  const principalTeams = teams.items.filter((team) => team.kind !== 'access')
  const roleTeams = principalTeams.slice(0, MAX_ROLE_SOURCE_TEAMS)
  const roleTeamsCapped = principalTeams.length > roleTeams.length

  const [inheritedRoles, fieldSecurityProfiles, recordShares] = await Promise.all([
    teamsUnavailable
      ? unavailable<EffectiveRole>()
      : section('team roles', async () => {
          const results = await perTeam('team roles', roleTeams, async (team) => {
            const page = await readDataversePages<Record<string, unknown>>(
              instanceUrl,
              token,
              `/teams(${team.teamId})/teamroles_association?$select=${ROLE_SELECT}`,
            )
            return { items: page.items.map((row) => mapRole(row, 'team', team)), truncated: page.truncated }
          })
          return combine(null, results, roleTeamsCapped || teams.status === 'truncated')
        }),
    section('field security profiles', async () => {
      const direct = await readDataversePages<Record<string, unknown>>(
        instanceUrl,
        token,
        `/systemusers(${userId})/systemuserprofiles_association?$select=${PROFILE_SELECT}`,
      )
      const directItems = direct.items.map((row): FieldSecurityProfileAssignment => ({
        profileId: String(row.fieldsecurityprofileid ?? ''),
        name: stringOrNull(row.name) ?? '',
        source: 'direct',
        teamId: null,
        teamName: null,
      }))
      if (teamsUnavailable) {
        return { items: directItems, truncated: direct.truncated, partial: true }
      }
      const results = await perTeam('team field security profiles', roleTeams, async (team) => {
        const page = await readDataversePages<Record<string, unknown>>(
          instanceUrl,
          token,
          `/teams(${team.teamId})/teamprofiles_association?$select=${PROFILE_SELECT}`,
        )
        return {
          items: page.items.map((row): FieldSecurityProfileAssignment => ({
            profileId: String(row.fieldsecurityprofileid ?? ''),
            name: stringOrNull(row.name) ?? '',
            source: 'team',
            teamId: team.teamId,
            teamName: team.name,
          })),
          truncated: page.truncated,
        }
      })
      return combine({ items: directItems, truncated: direct.truncated }, results, roleTeamsCapped)
    }),
    section('record shares', () =>
      loadRecordShares(
        instanceUrl,
        token,
        userId,
        teamsUnavailable ? null : roleTeams,
        roleTeamsCapped || teams.status === 'truncated',
      ),
    ),
  ])

  return { user, directRoles, teams, inheritedRoles, recordShares, fieldSecurityProfiles }
}

async function loadRecordShares(
  instanceUrl: string,
  token: string,
  userId: string,
  principalTeams: UserTeam[] | null,
  teamsTruncated: boolean,
): Promise<{ items: RecordShare[]; truncated: boolean; partial: boolean }> {
  const teamNames = new Map((principalTeams ?? []).map((team) => [team.teamId.toLowerCase(), team.name]))
  const principals = [userId, ...(principalTeams ?? []).map((team) => team.teamId)]
  const items: RecordShare[] = []
  let truncated = teamsTruncated

  for (let i = 0; i < principals.length; i += SHARE_PRINCIPAL_CHUNK) {
    const chunk = principals.slice(i, i + SHARE_PRINCIPAL_CHUNK)
    const principalFilter = chunk.map((id) => `principalid eq ${id}`).join(' or ')
    const qp = new URLSearchParams({
      $select:
        'principalobjectaccessid,principalid,principaltypecode,objectid,objecttypecode,accessrightsmask,inheritedaccessrightsmask,changedon',
      // Only explicit grants: inherited-only rows come from ownership or access teams, not a share.
      $filter: `(${principalFilter}) and accessrightsmask ne 0`,
    })
    const page = await readDataversePages<Record<string, unknown>>(
      instanceUrl,
      token,
      `/principalobjectaccessset?${qp.toString()}`,
      { maxPages: MAX_SHARE_PAGES_PER_CHUNK },
    )
    truncated ||= page.truncated
    for (const row of page.items) {
      const principalId = String(row.principalid ?? '')
      const teamName = teamNames.get(principalId.toLowerCase()) ?? null
      items.push({
        id: String(row.principalobjectaccessid ?? ''),
        principalType: principalId.toLowerCase() === userId.toLowerCase() ? 'user' : 'team',
        principalId,
        teamName,
        table: stringOrNull(row.objecttypecode) ?? String(row.objecttypecode ?? ''),
        recordId: String(row.objectid ?? ''),
        rights: decodeAccessRights(numberOrNull(row.accessrightsmask)),
        inheritedRights: decodeAccessRights(numberOrNull(row.inheritedaccessrightsmask)),
        changedOn: stringOrNull(row.changedon),
      })
    }
  }

  // Without the team list only direct shares are known; label the section partial.
  return { items, truncated, partial: principalTeams === null }
}
