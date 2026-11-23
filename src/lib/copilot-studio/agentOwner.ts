import { GUID_RE } from '@/lib/validators'

export type AgentOwnerType = 'user' | 'team'

export interface AgentOwner {
  /** Dataverse owner row id (systemuserid or teamid), not an Entra object id. */
  id: string | null
  /** Formatted owner name from Dataverse; null when Dataverse did not return one. */
  displayName: string | null
  type: AgentOwnerType | null
}

/** Annotations needed to read an owner lookup's name and target table. */
export const OWNER_ANNOTATIONS =
  'OData.Community.Display.V1.FormattedValue,Microsoft.Dynamics.CRM.lookuplogicalname'

const OWNER_VALUE = '_ownerid_value'

function toOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Reads the owner lookup from a Dataverse `bot` row. A bare GUID is never
 * reported as a display name: when Dataverse returns no formatted value the
 * name stays null so callers can show an explicit "name unavailable" state.
 */
export function parseBotOwner(row: Record<string, unknown>): AgentOwner {
  const id = toOptionalString(row[OWNER_VALUE])
  const formatted = toOptionalString(row[`${OWNER_VALUE}@OData.Community.Display.V1.FormattedValue`])
  const logicalName = toOptionalString(row[`${OWNER_VALUE}@Microsoft.Dynamics.CRM.lookuplogicalname`])
  const displayName = formatted && !GUID_RE.test(formatted) ? formatted : null
  const type: AgentOwnerType | null =
    logicalName === 'systemuser' ? 'user' : logicalName === 'team' ? 'team' : null
  return { id, displayName, type }
}
