import 'server-only'

import type { DriftSignalResult, DriftSnapshot } from '../types'
import { causeFromDelegatedAuth } from '@/lib/accessCause'
import { safeCollect, unavailable, type CollectorContext } from './shared'
import { collectEnvironments } from './environments'
import { collectAllocations } from './allocations'
import { collectAgentLimits } from './agentLimits'
import { collectBillingPolicies } from './billingPolicies'
import { collectDataverseCapacity } from './dataverseCapacity'
import { collectHarnessAdoption } from './harnessAdoption'
import { collectAzureSpend } from './azureSpend'
import { collectConsumption } from './consumption'

/**
 * Capture a full drift snapshot.
 *
 * The environment inventory is collected first because the allocation, agent
 * limit, harness, and consumption collectors all need environment identity to
 * label their facts. Everything else runs in parallel.
 *
 * All collectors are delegated-token only: the snapshot therefore reflects what
 * the signed-in admin is entitled to see, and every upstream call is attributed
 * to the real user in the tenant audit log.
 */
export async function captureDriftSnapshot(tenantId: string): Promise<DriftSnapshot> {
  const capturedAt = new Date().toISOString()

  const environmentOutcome = await safeCollectEnvironments()
  const context: CollectorContext = {
    tenantId,
    environments: environmentOutcome.environments,
  }

  const environmentNames = new Map(
    environmentOutcome.environments.map((env) => [env.environmentId, env.displayName])
  )

  const [
    allocations,
    agentLimits,
    billingPolicies,
    dataverseCapacity,
    harnessAdoption,
    azureSpend,
    consumption,
  ] = await Promise.all([
    safeCollect('allocations', () => collectAllocations(context)),
    safeCollect('agentLimits', () => collectAgentLimits(context)),
    safeCollect('billingPolicies', () => collectBillingPolicies()),
    safeCollect('dataverseCapacity', () => collectDataverseCapacity()),
    safeCollect('harnessAdoption', () => collectHarnessAdoption(environmentNames)),
    safeCollect('azureSpend', () => collectAzureSpend()),
    safeCollect('consumption', () => collectConsumption(tenantId, environmentNames)),
  ])

  const signals: DriftSignalResult[] = [
    environmentOutcome.result,
    allocations,
    agentLimits,
    billingPolicies,
    dataverseCapacity,
    harnessAdoption,
    azureSpend,
    consumption,
  ]

  return {
    id: `snapshot|${capturedAt}`,
    tenantId,
    capturedAt,
    signals,
  }
}

async function safeCollectEnvironments() {
  try {
    return await collectEnvironments()
  } catch (error) {
    const { isDelegatedAuthRequiredError } = await import('@/lib/auth/errors')
    if (isDelegatedAuthRequiredError(error)) {
      return {
        result: {
          signal: 'environments' as const,
          status: 'unauthorized' as const,
          facts: [],
          note: 'Your account needs to re-consent before environments can be read.',
          ...causeFromDelegatedAuth(error),
        },
        environments: [],
      }
    }
    console.error('[pp-drift:environments] collector failed:', error)
    return {
      result: unavailable('environments', 'This signal could not be collected.', undefined, { cause: 'service_unavailable' }),
      environments: [],
    }
  }
}
