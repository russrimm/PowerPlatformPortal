/** Shared between the server collector and the User Access page. */

/**
 * `partial` means some rows loaded but at least one sub-request failed, so the
 * list must not be read as complete. `truncated` means a page cap was reached.
 */
export type SectionStatus = 'ok' | 'partial' | 'truncated' | 'denied' | 'failed'

export interface AccessSection<T> {
  status: SectionStatus
  items: T[]
}

export type TeamKind = 'owner' | 'access' | 'entraSecurityGroup' | 'microsoft365Group' | 'unknown'

export interface DataverseUserSummary {
  id: string
  fullName: string
  email: string | null
  domainName: string | null
  businessUnitId: string | null
  businessUnitName: string | null
  isDisabled: boolean
  accessMode: string | null
}

export interface DataverseUserDetail extends DataverseUserSummary {
  entraObjectId: string | null
}

export interface UserTeam {
  teamId: string
  name: string
  kind: TeamKind
  teamType: number | null
  businessUnitId: string | null
  businessUnitName: string | null
  entraObjectId: string | null
  isDefault: boolean
  regardingRecordId: string | null
  regardingRecordName: string | null
  regardingTable: string | null
  templateId: string | null
  templateName: string | null
}

export interface EffectiveRole {
  roleId: string
  name: string
  businessUnitId: string | null
  businessUnitName: string | null
  isManaged: boolean
  source: 'direct' | 'team'
  teamId: string | null
  teamName: string | null
  teamKind: TeamKind | null
}

export interface RecordShare {
  id: string
  principalType: 'user' | 'team'
  principalId: string
  teamName: string | null
  table: string
  recordId: string
  rights: string[]
  inheritedRights: string[]
  changedOn: string | null
}

export interface FieldSecurityProfileAssignment {
  profileId: string
  name: string
  source: 'direct' | 'team'
  teamId: string | null
  teamName: string | null
}

export interface UserAccessResult {
  user: DataverseUserDetail
  directRoles: AccessSection<EffectiveRole>
  teams: AccessSection<UserTeam>
  inheritedRoles: AccessSection<EffectiveRole>
  recordShares: AccessSection<RecordShare>
  fieldSecurityProfiles: AccessSection<FieldSecurityProfileAssignment>
}
