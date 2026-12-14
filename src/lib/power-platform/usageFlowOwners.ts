/**
 * Flow-owner shapes and labels for the Power Platform usage page.
 *
 * The Power Automate usage dataset identifies a flow by ID only, so the BFF resolves each
 * flow's owner (Power Platform inventory, then Microsoft Graph) and returns one `FlowOwner` per
 * flow. This module has no server imports so the page, the BFF, and the tests share one set of
 * states and one wording. Every state that is not `resolved` is labelled; none renders as blank.
 */

export type FlowOwnerState =
  /** The owner's display name came back from the directory. */
  | 'resolved'
  /** The owner ID is known but the directory lookup failed, so the name is unknown. */
  | 'name-lookup-failed'
  /** The directory answered and has no user or service principal with that ID. */
  | 'account-not-found'
  /** Inventory has the flow and records no owner. */
  | 'no-owner'
  /** Inventory answered and has no flow with that ID. */
  | 'flow-not-found'
  /** Inventory could not be read for this flow, so its owner is unknown. */
  | 'lookup-failed'
  /** The usage row carries no flow ID to look up. */
  | 'no-flow-id'

export type FlowOwnerPrincipalType = 'user' | 'servicePrincipal'

export interface FlowOwner {
  state: FlowOwnerState
  /** Entra object ID of the owner, when inventory recorded one. */
  ownerId?: string
  displayName?: string
  userPrincipalName?: string
  principalType?: FlowOwnerPrincipalType
}

export type FlowOwnerLookupStatus = 'complete' | 'partial' | 'unavailable'

export type FlowOwnerLookupReason =
  | 'inventory-denied'
  | 'inventory-failed'
  | 'directory-reauth-required'
  | 'directory-denied'
  | 'directory-failed'
  | 'resource-id-missing'

export interface FlowOwnerLookup {
  /**
   * `complete`: every lookup succeeded (a flow with no owner or a deleted owner is a finding,
   * not a failure). `partial`: some owners are unknown. `unavailable`: none could be looked up.
   */
  status: FlowOwnerLookupStatus
  reason?: FlowOwnerLookupReason
  /** True when the failure is a Microsoft Graph consent gap rather than a sign-in problem. */
  consentRequired?: boolean
  /** Distinct flow IDs sent to the lookup. */
  requested: number
  /** Owner per flow, keyed by lowercase flow ID. */
  owners: Record<string, FlowOwner>
}

const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The column of a usage row that holds the flow ID, whatever its casing or separators. */
export function findUsageResourceIdColumn(columns: readonly string[]): string | null {
  return columns.find((column) => column.toLowerCase().replace(/[^a-z0-9]/g, '') === 'resourceid') ?? null
}

/** Lowercase flow ID for a usage cell, or null when the cell is not a GUID. */
export function normalizeFlowId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return GUID_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null
}

/** The owner recorded for a usage row's flow, or the matching fallback when none was looked up. */
export function ownerForFlow(lookup: FlowOwnerLookup | undefined, resourceId: unknown): FlowOwner {
  const id = normalizeFlowId(resourceId)
  if (!id) return { state: 'no-flow-id' }
  return lookup?.owners[id] ?? { state: 'lookup-failed' }
}

export interface FlowOwnerDescription {
  /** Display name, or the fallback wording for a state that has none. Never empty. */
  primary: string
  /** Second line: sign-in name, principal type, or what the fallback means. */
  secondary?: string
  /** `warning` for every state that is not a resolved name. */
  tone: 'normal' | 'warning'
  /** Full explanation for a tooltip, including the full owner ID when one is known. */
  title: string
}

function shortId(id: string): string {
  return `${id.slice(0, 8)}…`
}

export function describeFlowOwner(owner: FlowOwner): FlowOwnerDescription {
  const ownerId = owner.ownerId
  switch (owner.state) {
    case 'resolved': {
      const upn = owner.userPrincipalName
      const primary = owner.displayName || upn || (ownerId ? shortId(ownerId) : 'Unnamed owner')
      const secondary =
        owner.principalType === 'servicePrincipal'
          ? 'Service principal'
          : upn && upn !== primary
            ? upn
            : undefined
      const kind = owner.principalType === 'servicePrincipal' ? 'Service principal' : 'User'
      return {
        primary,
        secondary,
        tone: 'normal',
        title: [`${kind}: ${primary}`, upn && upn !== primary ? upn : null, ownerId ? `Owner ID ${ownerId}` : null]
          .filter(Boolean)
          .join(' · '),
      }
    }
    case 'name-lookup-failed':
      return {
        primary: 'Name not resolved',
        secondary: ownerId ? `Owner ID ${shortId(ownerId)}` : undefined,
        tone: 'warning',
        title: `The owner is recorded, but Microsoft Graph could not return the name${ownerId ? `. Owner ID ${ownerId}` : ''}. Refresh to try again.`,
      }
    case 'account-not-found':
      return {
        primary: 'Account not found',
        secondary: ownerId ? `Deleted or unavailable · ${shortId(ownerId)}` : 'Deleted or unavailable',
        tone: 'warning',
        title: `Microsoft Entra has no user or service principal with this owner ID${ownerId ? ` (${ownerId})` : ''}. The account was probably deleted, so the flow may be orphaned.`,
      }
    case 'no-owner':
      return {
        primary: 'No owner recorded',
        secondary: 'Possibly orphaned',
        tone: 'warning',
        title: 'Power Platform inventory lists this flow with no owner.',
      }
    case 'flow-not-found':
      return {
        primary: 'Flow not in inventory',
        secondary: 'Deleted or not yet indexed',
        tone: 'warning',
        title: 'Power Platform inventory has no flow with this ID, so its owner is unknown. The flow may have been deleted, or inventory may not have indexed it yet.',
      }
    case 'lookup-failed':
      return {
        primary: 'Owner lookup failed',
        secondary: 'Refresh to try again',
        tone: 'warning',
        title: 'The owner could not be read from Power Platform inventory, so it is unknown rather than empty.',
      }
    case 'no-flow-id':
      return {
        primary: 'No flow ID in row',
        secondary: 'Owner cannot be matched',
        tone: 'warning',
        title: 'This usage row has no flow ID, so its owner cannot be looked up.',
      }
  }
}

/** Sort key: resolved names alphabetically; every fallback sorts after them as one group. */
export function flowOwnerSortValue(owner: FlowOwner): string | null {
  if (owner.state !== 'resolved') return null
  return owner.displayName || owner.userPrincipalName || null
}

/**
 * CSV values for the owner: the name, or the same fallback wording as the table plus the full
 * owner ID so the file stays usable on its own, and the sign-in name in a second column.
 */
export function flowOwnerExportValues(owner: FlowOwner): { name: string; userPrincipalName: string } {
  const description = describeFlowOwner(owner)
  const name =
    owner.state === 'resolved'
      ? description.primary
      : owner.ownerId &&
          (owner.state === 'name-lookup-failed' || owner.state === 'account-not-found')
        ? `${description.primary} (owner ID ${owner.ownerId})`
        : description.primary
  return { name, userPrincipalName: owner.userPrincipalName ?? '' }
}

/** One sentence for the notice above the table; null when every owner lookup succeeded. */
export function describeFlowOwnerLookupProblem(lookup: FlowOwnerLookup | undefined): string | null {
  if (!lookup || lookup.status === 'complete') return null
  const scope =
    lookup.status === 'unavailable'
      ? 'Flow owners could not be looked up'
      : 'Some flow owners could not be looked up'
  switch (lookup.reason) {
    case 'inventory-denied':
      return `${scope}: Power Platform inventory denied access. Reading it needs the Power Platform Administrator role and the ResourceQuery.Resources.Read permission. Affected rows are labelled.`
    case 'inventory-failed':
      return `${scope}: Power Platform inventory did not answer. Affected rows are labelled; Refresh to try again.`
    case 'directory-reauth-required':
      return lookup.consentRequired
        ? 'Owner names could not be looked up: Microsoft Graph directory access needs admin consent (Directory.Read.All). Owner IDs are shown instead.'
        : 'Owner names could not be looked up: sign out and sign in again to renew Microsoft Graph access. Owner IDs are shown instead.'
    case 'directory-denied':
      return 'Owner names could not be looked up: Microsoft Graph denied the directory read. Owner IDs are shown instead.'
    case 'directory-failed':
      return 'Some owner names could not be looked up: Microsoft Graph did not answer. Owner IDs are shown instead; Refresh to try again.'
    case 'resource-id-missing':
      return 'Flow owners are not shown: the usage dataset returned no flow ID column to match against.'
    default:
      return `${scope}. Affected rows are labelled.`
  }
}
