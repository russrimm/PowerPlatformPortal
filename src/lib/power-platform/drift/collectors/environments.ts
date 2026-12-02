import 'server-only'

import { getBapTokenForUser } from '@/lib/graphClient'

import type { DriftFact, DriftSignalResult } from '../types'
import {
  fetchJson,
  toBoolOrNull,
  toStringOrNull,
  upstreamFailure,
  type EnvironmentSummary,
} from './shared'

/**
 * Environment inventory — the "new environment creation" signal, and the fan-out
 * source for the allocation and agent-limit collectors.
 *
 * Uses the BAP admin scope so the list covers every environment in the tenant
 * the caller administers, not just the ones they personally own.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/
 */

const ENVIRONMENTS_URL =
  'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments' +
  '?api-version=2021-04-01&$expand=properties.linkedEnvironmentMetadata'

interface BapEnvironment {
  name?: string
  properties?: {
    displayName?: string
    environmentSku?: string
    databaseType?: string
    createdTime?: string
    states?: { management?: { id?: string }; runtime?: { id?: string } }
    governanceConfiguration?: { protectionLevel?: string }
    isManaged?: boolean
    linkedEnvironmentMetadata?: { instanceUrl?: string }
  }
}

export interface EnvironmentCollectionResult {
  result: DriftSignalResult
  environments: EnvironmentSummary[]
}

export async function collectEnvironments(): Promise<EnvironmentCollectionResult> {
  const startedAt = Date.now()
  const token = await getBapTokenForUser()

  const response = await fetchJson<{ value?: BapEnvironment[] }>(
    ENVIRONMENTS_URL,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
    'environments'
  )

  if (!response.ok) {
    return {
      result: upstreamFailure(
        'environments',
        response.status,
        'The environment inventory API did not return a result.',
        startedAt
      ),
      environments: [],
    }
  }

  const environments: EnvironmentSummary[] = []
  const facts: DriftFact[] = []

  for (const env of response.data.value ?? []) {
    const environmentId = toStringOrNull(env.name)
    if (!environmentId) continue

    const properties = env.properties ?? {}
    const displayName = toStringOrNull(properties.displayName) ?? environmentId
    const environmentSku = toStringOrNull(properties.environmentSku)
    const databaseType = toStringOrNull(properties.databaseType)?.toLowerCase()
    let hasDataverse: boolean | null = null
    if (
      databaseType === 'commondataservice' ||
      toStringOrNull(properties.linkedEnvironmentMetadata?.instanceUrl) !== null
    ) {
      hasDataverse = true
    } else if (databaseType === 'none') {
      hasDataverse = false
    }
    // `isManaged` moved under governanceConfiguration in newer payloads; accept
    // either shape so a schema change degrades to null rather than false.
    const isManaged =
      toBoolOrNull(properties.isManaged) ??
      (properties.governanceConfiguration?.protectionLevel
        ? properties.governanceConfiguration.protectionLevel !== 'Basic'
        : null)
    const state = toStringOrNull(properties.states?.runtime?.id)
    const createdTime = toStringOrNull(properties.createdTime)

    environments.push({
      environmentId,
      displayName,
      environmentSku,
      isManaged,
      state,
      createdTime,
    })

    facts.push({
      key: environmentId,
      label: displayName,
      attributes: {
        environmentSku,
        isManaged,
        state,
      },
      context: {
        environmentId,
        createdTime,
        hasDataverse,
      },
    })
  }

  return {
    result: {
      signal: 'environments',
      status: 'ok',
      facts,
      durationMs: Date.now() - startedAt,
    },
    environments,
  }
}
