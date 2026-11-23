import 'server-only'

import { getPowerPlatformTokenForUser } from '@/lib/graphClient'

import type { DriftFact, DriftSignalResult } from '../types'
import { fetchJson, toStringOrNull, unavailable } from './shared'

/**
 * Pay-as-you-go billing policy drift.
 *
 * A billing policy is the link between a set of Power Platform environments and
 * an Azure subscription that absorbs their metered spend, so a new or retargeted
 * policy is a new spend channel — the highest-severity drift in this report.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/billing-policy/list-billing-policies
 */

const BILLING_POLICIES_URL =
  'https://api.powerplatform.com/licensing/billingPolicies?api-version=2024-10-01'

interface BillingPolicy {
  id?: string
  name?: string
  status?: string
  location?: string
  billingInstrument?: {
    id?: string
    resourceGroup?: string
    subscriptionId?: string
  }
  environments?: Array<{ id?: string }>
}

export async function collectBillingPolicies(): Promise<DriftSignalResult> {
  const startedAt = Date.now()
  const token = await getPowerPlatformTokenForUser()

  const response = await fetchJson<{ value?: BillingPolicy[] }>(
    BILLING_POLICIES_URL,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
    'billingPolicies'
  )

  if (!response.ok) {
    return unavailable(
      'billingPolicies',
      'The billing policy API did not return a result.',
      startedAt
    )
  }

  const facts: DriftFact[] = (response.data.value ?? []).flatMap((policy) => {
    const id = toStringOrNull(policy.id)
    if (!id) return []

    return [
      {
        key: id,
        label: toStringOrNull(policy.name) ?? id,
        attributes: {
          status: toStringOrNull(policy.status),
          location: toStringOrNull(policy.location),
          billingInstrumentSubscriptionId: toStringOrNull(policy.billingInstrument?.subscriptionId),
          billingInstrumentResourceGroup: toStringOrNull(policy.billingInstrument?.resourceGroup),
          // Environment membership is the blast radius of the policy, so a
          // change in count is itself drift worth surfacing.
          environmentCount: Array.isArray(policy.environments) ? policy.environments.length : 0,
        },
        context: {
          policyId: id,
        },
      } satisfies DriftFact,
    ]
  })

  return {
    signal: 'billingPolicies',
    status: 'ok',
    facts,
    durationMs: Date.now() - startedAt,
  }
}
