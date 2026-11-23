/**
 * Eligibility rules for linking a pay-as-you-go billing policy to a new
 * environment from the environment request form. Shared by the form (to
 * filter choices) and the request route (to validate the submitted ID).
 *
 * Billing policy shape:
 * https://learn.microsoft.com/rest/api/power-platform/licensing/billing-policy/get-billing-policy
 */

export interface BillingPolicySummary {
  id: string
  name: string
  location: string
  status: string
  subscriptionId?: string
  resourceGroup?: string
  /**
   * `true` when the policy bills Dataverse database storage as pay-as-you-go,
   * `false` when it explicitly does not, and `null` when the response did not
   * describe its entitlements.
   */
  dataverseDatabasePayg: boolean | null
}

export type BillingPolicyIneligibility = 'disabled' | 'location_mismatch' | 'no_dataverse_payg'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readDataverseDatabasePayg(entitlements: unknown): boolean | null {
  if (!Array.isArray(entitlements)) return null
  const database = entitlements
    .map(asRecord)
    .find((e) => e?.productCategory === 'Dataverse' && e?.entitlementId === 'Database')
  if (!database) return false
  return database.payAsYouGoState === true
}

/** Parse one upstream billing policy; returns `null` when required fields are missing. */
export function parseBillingPolicy(value: unknown): BillingPolicySummary | null {
  const record = asRecord(value)
  if (!record) return null
  const id = asString(record.id)
  const name = asString(record.name)
  const location = asString(record.location)
  const status = asString(record.status)
  if (!id || !name || !location || !status) return null
  const instrument = asRecord(record.billingInstrument)
  return {
    id,
    name,
    location,
    status,
    subscriptionId: asString(instrument?.subscriptionId),
    resourceGroup: asString(instrument?.resourceGroup),
    dataverseDatabasePayg: readDataverseDatabasePayg(record.payGoEntitlements),
  }
}

/**
 * Returns why a policy cannot be linked to an environment in `location`, or
 * `null` when it can. Fails closed: a policy is eligible only when its
 * entitlements explicitly bill Dataverse database storage as pay-as-you-go,
 * because linking any other policy would not avoid the capacity check.
 */
export function billingPolicyIneligibility(
  policy: BillingPolicySummary,
  location: string,
): BillingPolicyIneligibility | null {
  if (policy.status.toLowerCase() !== 'enabled') return 'disabled'
  if (policy.location.toLowerCase() !== location.trim().toLowerCase()) return 'location_mismatch'
  if (policy.dataverseDatabasePayg !== true) return 'no_dataverse_payg'
  return null
}

export const BILLING_POLICY_INELIGIBILITY_MESSAGES: Record<BillingPolicyIneligibility, string> = {
  disabled: 'The selected billing policy is not enabled.',
  location_mismatch: 'The selected billing policy is for a different location than the environment.',
  no_dataverse_payg: 'The selected billing policy does not bill Dataverse storage as pay-as-you-go.',
}
