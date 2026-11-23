import 'server-only'

import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'

import type { DriftFact, DriftSignalResult } from '../types'
import { fetchJson, toBoolOrNull, toStringOrNull, unavailable } from './shared'

/**
 * Harness adoption — the split between Modern (harness-built) and Classic
 * agents, derived from the inventory `isCLIAgent` property on
 * `microsoft.copilotstudio/agents`.
 *
 * Aggregated per environment rather than per agent: a tenant can hold thousands
 * of agents, and per-agent facts would make every new agent a drift finding
 * without telling the operator anything about adoption.
 *
 * Reference: https://learn.microsoft.com/en-us/power-platform/admin/inventory-api
 */

const PAGE_SIZE = 1000
const MAX_PAGES = 10

interface AgentRow {
  environmentId?: unknown
  isCLIAgent?: unknown
  isQuarantined?: unknown
}

interface EnvironmentTally {
  modern: number
  classic: number
  unknown: number
  quarantined: number
}

interface InventoryPage {
  data?: AgentRow[]
  value?: AgentRow[]
  skipToken?: string | null
}

export async function collectHarnessAdoption(
  environmentNames: ReadonlyMap<string, string>
): Promise<DriftSignalResult> {
  const startedAt = Date.now()
  const token = await getPowerPlatformTokenForUser()

  const tallies = new Map<string, EnvironmentTally>()
  let skipToken: string | null = null
  let pageCount = 0
  let sawAnyPage = false

  do {
    // Explicitly annotated: `query` reads `skipToken`, which is assigned from
    // `response`, which is built from `query`. Without an annotation TypeScript
    // cannot break that inference cycle.
    const query: Record<string, unknown> = {
      TableName: 'PowerPlatformResources',
      Options: {
        Top: PAGE_SIZE,
        ...(skipToken ? { SkipToken: skipToken } : {}),
      },
      Clauses: [
        {
          $type: 'where',
          FieldName: 'type',
          Operator: '==',
          Values: ["'microsoft.copilotstudio/agents'"],
        },
        {
          $type: 'project',
          FieldList: [
            'environmentId = tostring(properties.environmentId)',
            'isCLIAgent = properties.isCLIAgent',
            'isQuarantined = properties.isQuarantined',
          ],
        },
      ],
    }

    const response: Awaited<ReturnType<typeof fetchJson<InventoryPage>>> = await fetchJson<InventoryPage>(
      INVENTORY_QUERY_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(query),
      },
      'harnessAdoption'
    )

    if (!response.ok) {
      // Partial data is still useful; only a total failure is unavailable.
      if (!sawAnyPage) {
        return unavailable(
          'harnessAdoption',
          'The Power Platform inventory API did not return a result.',
          startedAt
        )
      }
      break
    }

    sawAnyPage = true
    const rows = Array.isArray(response.data.data)
      ? response.data.data
      : Array.isArray(response.data.value)
        ? response.data.value
        : []

    for (const row of rows) {
      const environmentId = toStringOrNull(row.environmentId) ?? 'unknown'
      const tally = tallies.get(environmentId) ?? {
        modern: 0,
        classic: 0,
        unknown: 0,
        quarantined: 0,
      }

      const isCli = toBoolOrNull(row.isCLIAgent)
      if (isCli === true) tally.modern += 1
      else if (isCli === false) tally.classic += 1
      else tally.unknown += 1

      if (toBoolOrNull(row.isQuarantined) === true) tally.quarantined += 1

      tallies.set(environmentId, tally)
    }

    skipToken = response.data.skipToken ?? null
    pageCount += 1
  } while (skipToken && pageCount < MAX_PAGES)

  const facts: DriftFact[] = [...tallies.entries()].map(([environmentId, tally]) => {
    const total = tally.modern + tally.classic + tally.unknown
    return {
      key: environmentId,
      label: environmentNames.get(environmentId) ?? environmentId,
      attributes: {
        modernAgents: tally.modern,
        classicAgents: tally.classic,
        totalAgents: total,
        quarantinedAgents: tally.quarantined,
        // Adoption rate is the number the program is actually measured on.
        modernSharePercent: total > 0 ? Math.round((tally.modern / total) * 100) : 0,
      },
      context: {
        environmentId,
        generationUnknown: tally.unknown,
      },
    }
  })

  return {
    signal: 'harnessAdoption',
    status: 'ok',
    facts,
    note:
      skipToken && pageCount >= MAX_PAGES
        ? 'Inventory paging stopped at the page limit; counts may be partial.'
        : undefined,
    durationMs: Date.now() - startedAt,
  }
}
