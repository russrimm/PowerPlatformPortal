import type { PowerPlatformLicenseFamily, PowerPlatformLicenseTier } from './sku-catalog'

/** How a source read ended. A failed or unpermitted read is never an empty result. */
export type SourceAvailability =
  | { status: 'available' }
  | { status: 'unavailable'; reason: 'permission' | 'license' | 'not-configured' | 'throttled' | 'failed' }

export interface ReclamationSkuSummary {
  skuId: string
  skuPartNumber: string
  productName: string
  tier: PowerPlatformLicenseTier
  family: PowerPlatformLicenseFamily
  /** `consumedUnits` from Graph: seats assigned in the tenant. */
  assigned: number
  /** `prepaidUnits.enabled` from Graph: seats purchased. */
  purchased: number
  /** Holders actually read for this SKU. Lower than `assigned` when the read was truncated. */
  holdersRead: number
}

export interface ReclamationLicense {
  skuId: string
  skuPartNumber: string
  productName: string
  tier: PowerPlatformLicenseTier
  family: PowerPlatformLicenseFamily
  source: 'direct' | 'group' | 'direct-and-group' | 'unknown'
  /** Groups that assign this license. Names are null when they could not be resolved. */
  groups: Array<{ id: string; displayName: string | null }>
  /** Graph's assignment state, for example `Active` or `Error`. */
  state: string | null
}

export interface SignInTimes {
  lastInteractive: string | null
  lastNonInteractive: string | null
  lastSuccessful: string | null
}

export interface ReclamationHolder {
  userId: string
  displayName: string
  userPrincipalName: string
  department: string | null
  jobTitle: string | null
  accountEnabled: boolean | null
  userType: string | null
  createdDateTime: string | null
  /** Reclaimable-tier licenses only. */
  licenses: ReclamationLicense[]
  /** `null` when the sign-in source was unavailable; the fields are null when the user has never signed in. */
  signIn: SignInTimes | null
}

export type ActivitySource =
  | {
      status: 'available'
      /** Start of the stored Power Platform audit records. `null` when none are stored. */
      windowStart: string | null
      /** End of the last audit window the ingest job saved completely, when known. */
      ingestedThrough: string | null
      /** Lowercase UPN to the time of the newest `LaunchPowerApp` record. */
      lastLaunchByUser: Record<string, string>
    }
  | { status: 'unavailable'; reason: 'permission' | 'not-configured' | 'throttled' | 'failed' }

export interface ReclamationBaseDataset {
  generatedAt: string
  skus: ReclamationSkuSummary[]
  holders: ReclamationHolder[]
  /** False when a holder list was cut short by a page cap, a later-page failure, or the deadline. */
  holdersComplete: boolean
  signIn: SourceAvailability
  /** Seats bundled with Dynamics 365 licenses that carry Power Apps or Power Automate rights. Not reclaimable standalone. */
  dynamicsIncludedSeats: number
  groupNamesResolved: boolean
}

export type ReclamationStatus =
  | 'active'
  | 'disabled-account'
  | 'no-sign-in'
  | 'inactive'
  | 'no-activity-found'
  | 'insufficient-window'
  | 'unknown'

export type ReclamationConfidence = 'high' | 'medium' | 'low' | 'none'

export type ReclamationFlag = 'disabled' | 'guest' | 'service-account'

export type PowerAppsActivityState = 'found' | 'none-in-window' | 'unavailable'
export type SignInState = 'known' | 'none-recorded' | 'unavailable'

export interface ReclamationRow {
  userId: string
  displayName: string
  userPrincipalName: string
  department: string | null
  jobTitle: string | null
  accountEnabled: boolean | null
  userType: string | null
  flags: ReclamationFlag[]
  licenses: ReclamationLicense[]
  licenseSource: 'direct' | 'group' | 'direct-and-group' | 'mixed' | 'unknown'
  powerAppsActivity: PowerAppsActivityState
  lastPowerAppsActivity: string | null
  daysSincePowerAppsActivity: number | null
  signInState: SignInState
  lastSignIn: string | null
  daysSinceSignIn: number | null
  status: ReclamationStatus
  candidate: boolean
  confidence: ReclamationConfidence
  /** One sentence for the table and the drawer. */
  reason: string
}

export interface ReclamationSkuBreakdown extends ReclamationSkuSummary {
  candidates: number
}

export interface ReclamationSummary {
  premiumSeatsAssigned: number
  premiumHolders: number
  candidates: number
  highConfidenceCandidates: number
  active: number
  undetermined: number
  disabledAccounts: number
  skus: ReclamationSkuBreakdown[]
  dynamicsIncludedSeats: number
  /** Always `null`: the portal has no sourced price data for these licenses. */
  estimatedMonthlyCost: null
}

export interface ReclamationDataWindow {
  requestedDays: number
  /** Days of Power Platform audit records stored. `null` when the audit store could not be read. */
  powerAppsWindowDays: number | null
  powerAppsWindowStart: string | null
  powerAppsIngestedThrough: string | null
  coversRequestedPeriod: boolean | null
}

export interface ReclamationSourceNotes {
  licenses: SourceAvailability
  signIn: SourceAvailability
  powerAppsActivity: SourceAvailability
  /** Power Automate runs have no documented per-user source, so this is a fixed statement, not a failure. */
  powerAutomateActivity: { status: 'not-measured' }
}

export interface ReclamationReport {
  generatedAt: string
  /** When the activity data was last refreshed from its source, or the report time when unknown. */
  asOf: string
  days: number
  rows: ReclamationRow[]
  summary: ReclamationSummary
  window: ReclamationDataWindow
  sources: ReclamationSourceNotes
  /** False when the holder list was cut short. Counts then describe only the holders read. */
  complete: boolean
  groupNamesResolved: boolean
}
